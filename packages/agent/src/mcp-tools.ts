import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { Transport } from '@modelcontextprotocol/sdk/shared/transport.js';
import { dynamicTool, jsonSchema, type ToolSet } from 'ai';
import { HaanjiAgentError } from './errors.js';
import type { ConversationLimit } from './prompts.js';
import { failure, type TraceCollector } from './trace.js';
import { isObject, type TurnGate } from './turn-gate.js';

/** Every tool call goes through both. */
export interface ToolWiring {
  gate: TurnGate;
  trace: TraceCollector;
  /** What the user has said about a spending limit for this order. See `applyLimit`. */
  limit?: ConversationLimit;
}

export interface AgentTools {
  tools: ToolSet;
  close(): Promise<void>;
}

export interface RemoteMcp {
  /** The `/mcp` endpoint. */
  mcpUrl: string | URL;
  /** The user's Haanji token. It is sent only to `mcpUrl`. */
  bearerToken: string;
}

function readPayload(result: Awaited<ReturnType<Client['callTool']>>): Record<string, unknown> {
  if (isObject(result.structuredContent)) return result.structuredContent;
  const [first] = Array.isArray(result.content) ? result.content : [];
  const payload: unknown = JSON.parse(first?.type === 'text' ? first.text : '');
  if (!isObject(payload)) throw new Error('The tool returned no JSON object.');
  return payload;
}

const unavailable = (toolName: string) =>
  failure(
    'TOOL_UNAVAILABLE',
    'The ordering service did not answer.',
    toolName === 'place_order'
      ? 'The order may or may not have been placed. Do not call place_order again. Call view_cart: an empty cart means it was placed. Tell the user what you find.'
      : 'Check the current state with view_cart before trying again. If it keeps failing, tell the user.',
  );

const CAPPED_TOOLS = new Set(['add_to_cart', 'preview_order']);

/**
 * The user's own words decide max_total, not the model:
 * - a stated limit is always sent, and the model can lower it but never raise or remove it;
 * - a dropped limit is removed from the cart, unless the model sends a new amount;
 * - otherwise the model may pass an amount, but may not remove a limit the cart already has.
 */
export function applyLimit(name: string, args: unknown, limit: ConversationLimit): unknown {
  if (!CAPPED_TOOLS.has(name) || !isObject(args)) return args;
  const { max_total: asked, ...rest } = args;
  if (limit.kind === 'set') {
    const { amount } = limit;
    // A malformed amount counts as none: NaN would reach the server as null and remove the limit.
    const valid = typeof asked === 'number' && asked >= 0;
    return { ...rest, max_total: valid ? Math.min(asked, amount) : amount };
  }
  if (asked !== undefined && asked !== null) return args;
  return limit.kind === 'clear' ? { ...rest, max_total: null } : rest;
}

async function wrapTools(
  client: Client,
  { gate, trace, limit = { kind: 'none' } }: ToolWiring,
): Promise<ToolSet> {
  const { tools } = await client.listTools();
  return Object.fromEntries(
    tools.map(({ name, title, description, inputSchema }) => [
      name,
      dynamicTool({
        title,
        description,
        // Arguments are validated by the server, which explains mistakes in a structured way.
        inputSchema: jsonSchema(inputSchema as Parameters<typeof jsonSchema>[0]),
        execute: (args, { toolCallId, abortSignal }) => {
          const effectiveArgs = applyLimit(name, args, limit);
          return trace.record(toolCallId, name, effectiveArgs, async () => {
            const refusal = gate.check(name, effectiveArgs);
            if (refusal) return { ok: false, error: refusal };
            let payload: Record<string, unknown>;
            try {
              payload = readPayload(
                await client.callTool(
                  { name, arguments: isObject(effectiveArgs) ? effectiveArgs : {} },
                  undefined,
                  { signal: abortSignal },
                ),
              );
            } catch {
              payload = unavailable(name);
            }
            gate.observe(name, payload);
            return payload;
          });
        },
      }),
    ]),
  );
}

async function connect(transport: Transport, wiring: ToolWiring): Promise<AgentTools> {
  const client = new Client({ name: 'haanji-agent', version: '0.1.0' });
  try {
    await client.connect(transport);
    return { tools: await wrapTools(client, wiring), close: () => client.close() };
  } catch (cause) {
    await client.close().catch(() => {});
    throw isObject(cause) && cause.code === 401
      ? new HaanjiAgentError('MCP_UNAUTHORIZED', 'Please sign in again to continue ordering.', { cause })
      : new HaanjiAgentError('MCP_UNAVAILABLE', 'The ordering service is not reachable right now.', { cause });
  }
}

/** The user's tools over Streamable HTTP. This is what chat and evals use. */
export async function connectAgentTools(
  { mcpUrl, bearerToken }: RemoteMcp,
  wiring: ToolWiring,
): Promise<AgentTools> {
  const transport = new StreamableHTTPClientTransport(new URL(mcpUrl), {
    requestInit: { headers: { Authorization: `Bearer ${bearerToken}` } },
  });
  return connect(transport, wiring);
}

/**
 * The same tools from a server in this process, without HTTP. The caller has already
 * authenticated the user, e.g. `createHaanjiMcpServer({ commerce, user })`. Use a new server each time.
 */
export async function createAgentToolsFromMcpServer(
  server: McpServer,
  wiring: ToolWiring,
): Promise<AgentTools> {
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  await server.connect(serverSide);
  return connect(clientSide, wiring);
}
