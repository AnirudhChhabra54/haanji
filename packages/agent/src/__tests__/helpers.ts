import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { text as readText } from 'node:stream/consumers';
import {
  createCommerceService,
  type CommerceService,
  type EvalUserInput,
  type User,
} from '@haanji/commerce';
import { handleMcpHttpRequest } from '@haanji/mcp-server';
import { simulateReadableStream, type ModelMessage } from 'ai';
import { MockLanguageModelV4 } from 'ai/test';
import type { HaanjiTurnOptions } from '../index.js';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type Json = any;

type StreamOptions = Parameters<MockLanguageModelV4['doStream']>[0];
type StreamPart =
  Awaited<ReturnType<MockLanguageModelV4['doStream']>>['stream'] extends ReadableStream<infer P>
    ? P
    : never;

export interface Step {
  text?: string | string[];
  calls?: { name: string; args?: Record<string, unknown> | string }[];
  /** The output limit was reached. */
  cut?: boolean;
}
/** What the model does in one step. A function gets the results of the tools called so far. */
export type ScriptStep = Step | ((results: Json[]) => Step);

/** The payloads of all tool results in the prompt, oldest first. */
export function toolResults({ prompt }: Pick<StreamOptions, 'prompt'>): Json[] {
  return prompt.flatMap((message) =>
    message.role === 'tool'
      ? message.content.flatMap((part) =>
          part.type === 'tool-result' && part.output.type === 'json' ? [part.output.value] : [],
        )
      : [],
  );
}

/** A model that follows a script, one entry per step. Each step uses 1,000 + 100 tokens. */
export function scriptedModel(
  script: ScriptStep[],
  info: { provider?: string; modelId?: string } = {},
): MockLanguageModelV4 {
  let step = 0;
  return new MockLanguageModelV4({
    ...info,
    doStream: async (options) => {
      const entry = script[step++];
      if (!entry) throw new Error(`The script has no step ${step}.`);
      const { text = [], calls = [], cut } =
        typeof entry === 'function' ? entry(toolResults(options)) : entry;
      const deltas = typeof text === 'string' ? [text] : text;
      const chunks: StreamPart[] = [
        { type: 'stream-start', warnings: [] },
        ...(deltas.length
          ? [
              { type: 'text-start', id: 't' } as const,
              ...deltas.map((delta) => ({ type: 'text-delta', id: 't', delta }) as const),
              { type: 'text-end', id: 't' } as const,
            ]
          : []),
        ...calls.map(
          ({ name, args = {} }, index) =>
            ({
              type: 'tool-call',
              toolCallId: `${crypto.randomUUID()}-${step}-${index}`,
              toolName: name,
              input: typeof args === 'string' ? args : JSON.stringify(args),
            }) as const,
        ),
        {
          type: 'finish',
          finishReason: { unified: cut ? 'length' : calls.length ? 'tool-calls' : 'stop', raw: undefined },
          usage: {
            inputTokens: { total: 1000, noCache: 1000, cacheRead: undefined, cacheWrite: undefined },
            outputTokens: { total: 100, text: 100, reasoning: undefined },
          },
        },
      ];
      return {
        stream: simulateReadableStream({ chunks, initialDelayInMs: null, chunkDelayInMs: null }),
      };
    },
  });
}

export interface TestUser {
  user: User;
  token: string;
  /** Everything a turn needs apart from messages and a model. */
  turn: Pick<HaanjiTurnOptions, 'userProfile'> & { mcpUrl: string; bearerToken: string };
  orderCount(): Promise<number>;
}

export interface Harness {
  commerce: CommerceService;
  mcpUrl: string;
  /** Number of HTTP requests that /mcp has received. */
  requests(): number;
  advance(seconds: number): void;
  newUser(profile?: Partial<EvalUserInput>): Promise<TestUser>;
  close(): Promise<void>;
}

/** The full dataset in memory behind a real HTTP server on localhost. */
export async function createHarness(): Promise<Harness> {
  let now = Date.UTC(2026, 0, 15, 7);
  let requests = 0;
  const commerce = await createCommerceService({ mode: 'memory', now: () => now });
  const server = createServer(async (req, res) => {
    requests += 1;
    const response = await handleMcpHttpRequest(
      new Request(`http://localhost${req.url}`, {
        method: req.method,
        headers: req.headers as Record<string, string>,
        ...(req.method === 'POST' ? { body: await readText(req) } : {}),
      }),
      commerce,
    );
    res.writeHead(response.status, Object.fromEntries(response.headers));
    res.end(await response.text());
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const mcpUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}/mcp`;

  return {
    commerce,
    mcpUrl,
    requests: () => requests,
    advance: (seconds) => void (now += seconds * 1000),
    async newUser(profile = {}) {
      const { user, token } = await commerce.auth.createEvalUserAndToken({
        diet: 'nonveg',
        allergens: [],
        city: 'Bengaluru',
        ...profile,
      });
      return {
        user,
        token,
        turn: { userProfile: user, mcpUrl, bearerToken: token },
        orderCount: async () => (await commerce.listOrders(user)).length,
      };
    },
    async close() {
      server.closeAllConnections();
      await new Promise((resolve) => server.close(resolve));
      await commerce.close();
    },
  };
}

export const user = (content: string): ModelMessage => ({ role: 'user', content });
