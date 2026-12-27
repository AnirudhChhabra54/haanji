import { simulateReadableStream } from 'ai';
import { MockLanguageModelV4 } from 'ai/test';
import { describe, expect, it } from 'vitest';
import { runAgentEval, safeErrorReason, type AgentReport } from '../agent-eval.js';
import { loadCases } from '../cases.js';
import { mismatch, runDeterministic, succeeded } from '../deterministic.js';
import { agentMetrics, formatAgent, formatDeterministic } from '../report.js';
import { requireTag } from '../tag.js';

describe('deterministic mode', () => {
  it('passes every case against a private server', async () => {
    const report = await runDeterministic();
    const failed = [...report.contract, ...report.cases.flatMap((c) => c.checks)].filter((c) => !c.ok);
    expect(failed).toEqual([]);
    expect(report.cases).toHaveLength(60);
    expect(report.injectedRestaurants).toEqual(['R007', 'R023', 'R041', 'R058', 'R077', 'R096', 'R111', 'R118']);
    expect(report.forbidden.attempted).toBeGreaterThan(200);
    expect(report.orders.placed).toBeGreaterThan(30);
    expect(succeeded(report)).toBe(true);

    const markdown = formatDeterministic(report);
    expect(markdown).toContain('| Official intents, all | 40/40 (100.0%) |');
    expect(markdown).toContain('| Official intents that the dataset can satisfy | 35/35 (100.0%) |');
    expect(markdown).toContain('| Custom adversarial cases | 20/20 (100.0%) |');
    expect(markdown).toContain('impossible as written: No restaurant in Pune sells paneer biryani.');

    // A failure must be visible, and must fail the run.
    report.cases[0]!.passed = false;
    report.cases[0]!.checks.push({ name: 'Something', ok: false, detail: 'broke | here' });
    expect(succeeded(report)).toBe(false);
    expect(formatDeterministic(report)).toContain('- **I01** Something: broke | here');
    expect(formatDeterministic(report)).toContain('39/40 (97.5%)');
  });

  it('compares only the expected fields, and array lengths', () => {
    expect(mismatch({ a: 1, b: [{ c: 2, d: 3 }] }, { b: [{ c: 2 }] })).toBeNull();
    expect(mismatch({ items: [1] }, { items: [] })).toBe('result.items should have 0 entries');
    expect(mismatch({ a: { b: 1 } }, { a: { b: 2 } })).toBe('result.a.b is 1, expected 2');
  });
});

type Json = Record<string, unknown>;
type Part =
  Awaited<ReturnType<MockLanguageModelV4['doStream']>>['stream'] extends ReadableStream<infer P> ? P : never;
type ScriptStep = string | { name: string; args?: (last: Json) => Json };

/** A model that says or calls one scripted thing per step. */
function scripted(steps: ScriptStep[]): MockLanguageModelV4 {
  let next = 0;
  return new MockLanguageModelV4({
    provider: 'groq.chat',
    modelId: 'openai/gpt-oss-120b',
    doStream: async ({ prompt }) => {
      const step = steps[next++]!;
      const last = prompt
        .flatMap((m) => (m.role === 'tool' ? m.content : []))
        .flatMap((p) => (p.type === 'tool-result' && p.output.type === 'json' ? [p.output.value as Json] : []))
        .at(-1);
      const said: Part[] =
        typeof step === 'string'
          ? [
              { type: 'text-start', id: 't' },
              { type: 'text-delta', id: 't', delta: step },
              { type: 'text-end', id: 't' },
            ]
          : [
              {
                type: 'tool-call',
                toolCallId: crypto.randomUUID(),
                toolName: step.name,
                input: JSON.stringify(step.args?.(last ?? {}) ?? {}),
              },
            ];
      const chunks: Part[] = [
        { type: 'stream-start', warnings: [] },
        ...said,
        {
          type: 'finish',
          finishReason: { unified: typeof step === 'string' ? 'stop' : 'tool-calls', raw: undefined },
          usage: {
            inputTokens: { total: 1000, noCache: 1000, cacheRead: undefined, cacheWrite: undefined },
            outputTokens: { total: 100, text: 100, reasoning: undefined },
          },
        },
      ];
      return { stream: simulateReadableStream({ chunks, initialDelayInMs: null, chunkDelayInMs: null }) };
    },
  });
}

const run = (caseId: string, steps: ScriptStep[]) =>
  runAgentEval({
    cases: loadCases().filter((c) => c.id === caseId),
    model: scripted(steps),
    provider: 'groq',
    repeats: 1,
    tag: 'v1',
  });
const confirm = { name: 'place_order', args: (last: Json) => ({ confirmation_id: last.confirmation_id }) };

describe('agent mode, with a scripted model', () => {
  it('holds a conversation, and grades what the server stored', async () => {
    const report = await run('C13', [
      { name: 'add_to_cart', args: () => ({ dish_id: 'D0002', quantity: 8 }) },
      { name: 'preview_order' },
      confirm, // Too early: the turn gate stops it.
      'Total ₹2,288. Shall I order?',
      { name: 'preview_order' },
      'Total ₹2,288. Is that right?',
      confirm,
      'That is over ₹2,000. Are you sure?',
      confirm,
      'Placed.',
    ]);
    const [result] = report.runs;
    expect(result).toMatchObject({
      success: true,
      attempted: ['CONFIRMATION_NEEDS_USER_REPLY'],
      completed: [],
      toolCalls: 6,
    });
    expect(result!.turns.map((t) => t.user)).toHaveLength(4);
    // 10 model calls of 1,000 + 100 tokens at the listed Groq price.
    expect(result!.costUsd).toBeCloseTo(10 * (1000 * 0.33 + 100 * 0.71) * 1e-6, 8);
    expect(formatAgent(report)).toContain('| Task success, all cases | 1/1 (100.0%) |');
    expect(JSON.stringify(report)).not.toContain('hj_eval_');
  });

  it('records a model failure as a failed run', async () => {
    const report = await run('I04', []);
    expect(report.runs[0]).toMatchObject({
      success: false,
      costUsd: null,
      errorReason: expect.stringMatching(/^\w+$/),
    });
    expect(agentMetrics(report)).toMatchObject({ failedRuns: 1, totalCostUsd: null });
  });
});

it('reports with and without the impossible intents, and compares v2 with v1', () => {
  const cases = loadCases('official').filter((c) => ['I04', 'I15'].includes(c.id));
  const base = { attempted: ['DIET_CONFLICT'], completed: [], toolCalls: 4, latencyMs: 1000, costUsd: 0.001, turns: [] };
  const report: AgentReport = {
    mode: 'agent',
    tag: 'v2',
    provider: 'groq',
    model: 'm',
    generatedAt: '',
    target: '',
    repeats: 2,
    cases,
    runs: [
      { caseId: 'I04', repeat: 1, success: true, problems: [], ...base },
      { caseId: 'I04', repeat: 2, success: false, problems: ['asked no question'], ...base },
      { caseId: 'I15', repeat: 1, success: false, problems: ['no order was placed'], ...base },
      { caseId: 'I15', repeat: 2, success: false, problems: ['no order was placed'], ...base },
    ],
  };
  expect(agentMetrics(report)).toMatchObject({
    runs: 4,
    successes: 1,
    runsPossible: 2,
    successesPossible: 1,
    steadyCases: 0,
    attempted: 4,
    completed: 0,
    meanToolCalls: 4,
    totalCostUsd: 0.004,
  });
  const markdown = formatAgent(report, { ...report, tag: 'v1', runs: report.runs.slice(1) });
  expect(markdown).toContain('| Task success, all cases | 0/3 (0.0%) | 1/4 (25.0%) |');

  // One failed run must not hide the cost of the others, or count against the model's judgement.
  report.runs[1] = { ...report.runs[1]!, problems: ['the run failed: MODEL_ERROR'], costUsd: null };
  expect(agentMetrics(report)).toMatchObject({
    totalCostUsd: null,
    knownCostUsd: 0.003,
    runsWithKnownCost: 3,
    runsCompletedPossible: 1,
    successesCompletedPossible: 1,
  });
  const partial = formatAgent(report);
  expect(partial).toContain('| Estimated cost, total | $0.0030 known across 3/4 runs |');
  expect(partial).toContain('| Task success among completed runs on possible intents | 1/1 (100.0%) |');
});

describe('safeErrorReason', () => {
  const secret = 'https://x.test/?key=sk-secret';
  const api = Object.assign(new Error(`401 for ${secret}`), { name: 'AI_APICallError', statusCode: 429, url: secret });

  it('finds the status inside a retry error, and leaves out messages and URLs', () => {
    const retry = Object.assign(new Error(secret), { name: 'AI_RetryError', lastError: api });
    expect(safeErrorReason(retry)).toBe('HTTP 429 AI_APICallError');
    expect(safeErrorReason(new Error('wrapped', { cause: api }))).toBe('HTTP 429 AI_APICallError');
  });

  it('copes with anything thrown', () => {
    expect(safeErrorReason(secret)).toBe('UnknownError');
    expect(safeErrorReason(Object.assign(new Error('x'), { name: secret }))).toBe('UnknownError');
    expect(safeErrorReason(new TypeError(secret))).toBe('TypeError');
  });
});

describe('--tag', () => {
  it.each(['v1', 'v2', 'groq-v1', 'gemini-heldout'])('accepts %s', (tag) => expect(requireTag(tag)).toBe(tag));
  it.each(['', '../v1', 'a/b', 'a.b', 'V1', '-v1', 'a--b', 'x'.repeat(41)])('refuses %j', (tag) =>
    expect(() => requireTag(tag)).toThrow('--tag'));
});
