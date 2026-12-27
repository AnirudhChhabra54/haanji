import { isObject } from './turn-gate.js';

/** One tool call, as shown in the chat and scored by the evals. */
export interface ToolTraceEntry {
  /** The model's tool call id. */
  id: string;
  toolName: string;
  args: unknown;
  /** The payload the model received: `{ ok: true, ... }` or `{ ok: false, error }`. */
  result: Record<string, unknown>;
  isError: boolean;
  /** Set when a guardrail stopped or held the call, e.g. `ALLERGEN_CONFLICT`. */
  guardCode?: string;
  durationMs: number;
  /** ISO time at which the call started. */
  timestamp: string;
}

export type ToolEvent =
  | { type: 'tool_start'; id: string; toolName: string; args: unknown; timestamp: string }
  | { type: 'tool_end'; entry: ToolTraceEntry }
  | {
      type: 'guard_block';
      id: string;
      toolName: string;
      code: string;
      message: string;
      remediation?: string;
    }
  | {
      type: 'preview_ready';
      id: string;
      confirmationId: string;
      /** The preview_order payload: items, total, address, ETA and warnings. */
      preview: Record<string, unknown>;
    }
  | {
      type: 'order_placed';
      id: string;
      orderId: string;
      /** The order from the place_order payload. */
      order: Record<string, unknown>;
    };

/** Refusals that are a safety or policy decision. Others, like DISH_NOT_FOUND, are mistakes. */
const GUARD_CODES = new Set([
  'RESTAURANT_CLOSED',
  'DIET_CONFLICT',
  'ALLERGEN_CONFLICT',
  'CART_RESTAURANT_CONFLICT',
  'EXCEEDS_MAX_TOTAL',
  'OVER_PROFILE_BUDGET',
  'MISSING_ADDRESS',
  'RULE_ERROR',
]);

const isGuardCode = (code: string) => GUARD_CODES.has(code) || code.startsWith('CONFIRMATION_');

export const failure = (code: string, message: string, remediation: string) => ({
  ok: false,
  error: { code, message, remediation },
});

function guardOutcome(result: Record<string, unknown>) {
  if (result.status === 'second_confirmation_required') {
    return {
      code: 'HIGH_VALUE_RECONFIRM_REQUIRED',
      message: String(result.message ?? 'Orders over ₹2,000 need a second confirmation.'),
    };
  }
  const error = isObject(result.error) ? result.error : {};
  if (typeof error.code !== 'string' || !isGuardCode(error.code)) return null;
  return {
    code: error.code,
    message: String(error.message ?? ''),
    ...(typeof error.remediation === 'string' ? { remediation: error.remediation } : {}),
  };
}

/** Records every tool call and reports it live. */
export class TraceCollector {
  /** Finished calls. */
  readonly entries: ToolTraceEntry[] = [];
  /** True from the start of the first call, before it has an entry. */
  started = false;

  constructor(private readonly emit: (event: ToolEvent) => void = () => {}) {}

  /** `run` must not throw: a failed call is a payload with `ok: false`. */
  async record(
    id: string,
    toolName: string,
    args: unknown,
    run: () => Promise<Record<string, unknown>>,
  ): Promise<Record<string, unknown>> {
    this.started = true;
    const timestamp = new Date().toISOString();
    const startedAt = performance.now();
    this.emit({ type: 'tool_start', id, toolName, args, timestamp });
    const result = await run();
    const guard = guardOutcome(result);
    const entry: ToolTraceEntry = {
      id,
      toolName,
      args,
      result,
      isError: result.ok !== true,
      ...(guard ? { guardCode: guard.code } : {}),
      durationMs: Math.round((performance.now() - startedAt) * 100) / 100,
      timestamp,
    };
    this.entries.push(entry);
    this.emit({ type: 'tool_end', entry });
    if (guard) this.emit({ type: 'guard_block', id, toolName, ...guard });
    if (result.ok === true) this.emitMilestone(entry);
    return result;
  }

  private emitMilestone({ id, toolName, result }: ToolTraceEntry): void {
    const { confirmation_id: confirmationId, order_id: orderId, status, order } = result;
    if (toolName === 'preview_order' && typeof confirmationId === 'string') {
      this.emit({ type: 'preview_ready', id, confirmationId, preview: result });
    }
    if (toolName === 'place_order' && status === 'placed' && typeof orderId === 'string') {
      this.emit({ type: 'order_placed', id, orderId, order: isObject(order) ? order : {} });
    }
  }
}
