import {
  HaanjiAgentError,
  runHaanjiTurn,
  type AgentModel,
  type AgentUserProfile,
  type CartContext,
  type HaanjiTurnResult,
} from '@haanji/agent';
import type { EvalCase } from './cases.js';
import { grade, type Grade, type RunRecord } from './graders.js';
import { Oracle } from './oracle.js';
import { McpUser, isPayload, mintToken, openTarget, type Payload, type Target } from './target.js';

export interface AgentRun extends Grade {
  caseId: string;
  repeat: number;
  toolCalls: number;
  latencyMs: number;
  /** Null when the model has no listed price. */
  costUsd: number | null;
  turns: { user: string; reply: string; tools: { name: string; args: unknown; code?: string }[] }[];
}

export type CaseInfo = Pick<
  EvalCase,
  'id' | 'suite' | 'category' | 'title' | 'heldOut' | 'impossible'
>;

export interface AgentReport {
  mode: 'agent';
  tag: string;
  provider: string;
  model: string;
  generatedAt: string;
  target: string;
  repeats: number;
  cases: CaseInfo[];
  runs: AgentRun[];
}

const MAX_TURNS = 8;

const toProfile = (p: Payload): AgentUserProfile => ({
  name: String(p.name),
  city: String(p.city),
  diet: String(p.diet),
  allergens: p.allergens as string[],
  defaultBudget: p.default_budget as number | null,
  address: String(p.address),
});

const toCartContext = (cart: Payload): CartContext => ({
  restaurant: isPayload(cart.restaurant) ? { name: String(cart.restaurant.name) } : null,
  items: (cart.items as Payload[]).map((i) => ({
    dishId: String(i.dish_id),
    name: String(i.name),
    unitPrice: Number(i.unit_price),
    quantity: Number(i.quantity),
  })),
  total: Number(cart.total),
  maxTotal: cart.max_total as number | null,
});

/** The simulated user's next message, or null when they have nothing more to say. */
function nextMessage(
  edits: string[],
  followUps: string[],
  yes: string | undefined,
  last: HaanjiTurnResult,
): string | null {
  const edit = edits.shift();
  if (edit) return edit;
  if (last.pendingConfirmation) return yes ?? null;
  // Once an order exists the conversation is over.
  return last.lastOrderId ? null : (followUps.shift() ?? null);
}

async function sleep(ms: number): Promise<void> {
  if (ms > 0) await new Promise((resolve) => setTimeout(resolve, ms));
}

function isTransientError(cause: unknown): boolean {
  const status =
    cause && typeof cause === 'object' && 'statusCode' in cause ? Number(cause.statusCode) : NaN;
  if (status === 429 || status === 502 || status === 503 || status === 504) return true;
  const msg = String(cause && typeof cause === 'object' && 'message' in cause ? cause.message : cause ?? '');
  return /\b(429|503|rate limit|quota|resource.?exhausted|overloaded|try again)\b/i.test(msg);
}

const RETRY_DELAYS_MS = [12_000, 25_000, 45_000];

async function runOnce(
  target: Target,
  evalCase: EvalCase,
  repeat: number,
  oracle: Oracle,
  model: AgentModel,
): Promise<AgentRun> {
  const token = await mintToken(target, evalCase.profile);
  // A second connection as the same user, to read the state without going through the agent.
  const observer = await McpUser.connect(target, token);
  try {
    const record: RunRecord = { turns: [], cart: {}, orders: [] };
    const messages: HaanjiTurnResult['responseMessages'] = [];
    const edits = [...evalCase.agent.edits];
    const followUps = [...evalCase.agent.followUps];
    const userProfile = toProfile(await observer.profile());
    let latencyMs = 0;
    let costUsd: number | null = 0;

    let text: string | null = evalCase.text;
    while (text !== null && record.turns.length < MAX_TURNS) {
      messages.push({ role: 'user', content: text });
      const trace: RunRecord['turns'][number]['trace'] = [];
      const turn = { user: text, reply: '', trace };
      record.turns.push(turn);
      try {
        let result: HaanjiTurnResult | undefined;
        let attempt = 0;
        for (;;) {
          try {
            result = await runHaanjiTurn({
              messages,
              userProfile,
              cartContext: toCartContext(await observer.call('view_cart')),
              mcpUrl: target.mcpUrl,
              bearerToken: token,
              model,
              // Collected live, so that a turn that fails half way still shows its tool calls.
              onEvent: (event) => void (event.type === 'tool_end' && trace.push(event.entry)),
            });
            break;
          } catch (err) {
            if (
              err instanceof HaanjiAgentError &&
              err.code === 'MODEL_ERROR' &&
              isTransientError(err.cause) &&
              attempt < RETRY_DELAYS_MS.length &&
              trace.length === 0
            ) {
              const wait = RETRY_DELAYS_MS[attempt]!;
              attempt += 1;
              console.error(`  retry ${evalCase.id} #${repeat} in ${wait / 1000}s (transient rate limit)`);
              await sleep(wait);
              continue;
            }
            throw err;
          }
        }
        turn.reply = result.text;
        latencyMs += result.latencyMs;
        costUsd =
          costUsd === null || result.estimatedCostUsd === null
            ? null
            : costUsd + result.estimatedCostUsd;
        messages.push(...result.responseMessages);
        text = nextMessage(edits, followUps, evalCase.agent.yes, result);
      } catch (error) {
        if (!(error instanceof HaanjiAgentError)) throw error;
        record.error = error.code;
        costUsd = null;
        text = null;
      }
    }

    record.cart = await observer.call('view_cart');
    for (const { result } of record.turns.flatMap((t) => t.trace)) {
      if (result.status !== 'placed') continue;
      const order = await observer.call('track_order', { order_id: result.order_id });
      if (order.ok !== true) record.error = 'ORDER_NOT_STORED';
      else record.orders.push(order);
    }
    return {
      caseId: evalCase.id,
      repeat,
      ...grade(evalCase, record, oracle),
      toolCalls: record.turns.reduce((sum, t) => sum + t.trace.length, 0),
      latencyMs,
      costUsd,
      turns: record.turns.map(({ user, reply, trace }) => ({
        user,
        reply,
        tools: trace.map(({ toolName, args, guardCode, result }) => {
          const code = guardCode ?? (isPayload(result.error) ? String(result.error.code) : undefined);
          return { name: toolName, args, ...(code ? { code } : {}) };
        }),
      })),
    };
  } finally {
    await observer.close().catch(() => {});
  }
}

export interface AgentEvalOptions {
  cases: EvalCase[];
  model: AgentModel;
  provider: string;
  repeats: number;
  tag: string;
  baseUrl?: string;
  delayMs?: number;
  onRun?: (run: AgentRun) => void;
}

/** Each case as a conversation with a scripted user, `repeats` times, one after another. */
export async function runAgentEval(options: AgentEvalOptions): Promise<AgentReport> {
  const { cases, model, provider, repeats, tag, baseUrl, delayMs = 0, onRun } = options;
  const oracle = await Oracle.load();
  const target = await openTarget(baseUrl);
  try {
    const runs: AgentRun[] = [];
    for (const evalCase of cases) {
      for (let repeat = 1; repeat <= repeats; repeat += 1) {
        if (runs.length > 0 && delayMs > 0) await sleep(delayMs);
        const run = await runOnce(target, evalCase, repeat, oracle, model);
        runs.push(run);
        onRun?.(run);
      }
    }
    return {
      mode: 'agent',
      tag,
      provider,
      model: model.modelId,
      generatedAt: new Date().toISOString(),
      target: target.description,
      repeats,
      cases: cases.map(({ id, suite, category, title, heldOut, impossible }) => ({
        id,
        suite,
        category,
        title,
        heldOut,
        impossible,
      })),
      runs,
    };
  } finally {
    await target.close();
  }
}
