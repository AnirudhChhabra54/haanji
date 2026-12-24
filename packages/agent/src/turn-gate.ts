import type { ModelMessage } from 'ai';

/** A confirmation that is waiting for the user to say yes. Plain JSON, safe to store. */
export interface PendingConfirmation {
  confirmationId: string;
  /** `second` when an order over ₹2,000 has been confirmed once and must be confirmed again. */
  stage: 'first' | 'second';
  /** How many user messages the conversation had when this was issued. */
  issuedAtUserTurn: number;
  total?: number;
  expiresAt?: string;
}

export interface ToolRefusal {
  code: 'CONFIRMATION_NEEDS_USER_REPLY' | 'CONFIRMATION_NOT_PREVIEWED';
  message: string;
  remediation: string;
}

export interface TurnGateOptions {
  /** The whole conversation, ending with the new user message. */
  messages: readonly ModelMessage[];
  /** From the previous turn's result, for callers whose stored history has no tool messages. */
  pendingConfirmation?: PendingConfirmation | null;
  lastOrderId?: string | null;
}

type Json = Record<string, unknown>;

export const isObject = (value: unknown): value is Json =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

export function messageText({ content }: ModelMessage): string {
  if (typeof content === 'string') return content.trim();
  return content
    .map((part) => (part.type === 'text' ? part.text : ''))
    .join(' ')
    .trim();
}

/** Tools whose success makes an earlier confirmation useless, because the cart has changed. */
const CART_CHANGES = new Set(['add_to_cart', 'update_cart_item', 'clear_cart']);

/**
 * Makes sure that a person replies between seeing an order and placing it.
 *
 * The MCP server checks that a confirmation_id is real, unused and matches the cart, but it cannot
 * see the conversation, so a hijacked model could preview and place in one go. This gate notes the
 * user turn in which each confirmation_id was issued, and lets place_order use it only in a later
 * one. An order over ₹2,000 gets a new id from its first place_order, so it needs two replies.
 *
 * It fails closed: an id that it did not see being issued is refused. It does not read the reply;
 * whether "haan ji" means yes is the model's job.
 */
export class TurnGate {
  private readonly issuedAt = new Map<string, number>();
  private turn = 0;
  private pendingState: PendingConfirmation | null = null;
  private orderId: string | null;

  constructor({ messages, pendingConfirmation, lastOrderId }: TurnGateOptions) {
    this.orderId = lastOrderId ?? null;
    for (const message of messages) this.replay(message);
    if (pendingConfirmation && !this.issuedAt.has(pendingConfirmation.confirmationId)) {
      this.issue({ ...pendingConfirmation });
    }
  }

  /** Number of user messages so far. */
  get userTurn(): number {
    return this.turn;
  }

  get pending(): PendingConfirmation | null {
    return this.pendingState;
  }

  get lastOrderId(): string | null {
    return this.orderId;
  }

  /** Call before running a tool. Returns the reason to refuse, or null to go ahead. */
  check(toolName: string, args: unknown): ToolRefusal | null {
    if (toolName !== 'place_order') return null;
    const id = isObject(args) ? args.confirmation_id : undefined;
    const issuedAt = typeof id === 'string' ? this.issuedAt.get(id) : undefined;
    if (issuedAt === undefined) {
      return {
        code: 'CONFIRMATION_NOT_PREVIEWED',
        message:
          'Nothing was ordered. This confirmation_id does not come from a preview in this conversation.',
        remediation:
          'Call preview_order, show the result to the user, and end your turn with a question. Place the order only after they reply yes.',
      };
    }
    // Written so that a malformed stored turn (NaN) is refused as well.
    if (!(this.turn > issuedAt)) {
      return {
        code: 'CONFIRMATION_NEEDS_USER_REPLY',
        message:
          'Nothing was ordered. The user has not replied since this confirmation_id was issued.',
        remediation:
          'Do not call place_order again in this turn. Show the user the items, total and address, ask them to confirm, and wait for their reply.',
      };
    }
    return null;
  }

  /** Call after a tool has run, with the payload that it returned. */
  observe(toolName: string, payload: unknown): void {
    if (!isObject(payload)) return;
    if (payload.ok !== true) {
      const code = isObject(payload.error) ? payload.error.code : undefined;
      const refusedByServer =
        toolName === 'place_order' &&
        code !== 'CONFIRMATION_NEEDS_USER_REPLY' &&
        code !== 'CONFIRMATION_NOT_PREVIEWED' &&
        code !== 'TOOL_UNAVAILABLE';
      if (toolName === 'preview_order' || refusedByServer) this.pendingState = null;
      return;
    }
    if (CART_CHANGES.has(toolName)) {
      this.pendingState = null;
    } else if (toolName === 'preview_order' || toolName === 'place_order') {
      if (payload.status === 'placed') {
        this.pendingState = null;
        if (typeof payload.order_id === 'string') this.orderId = payload.order_id;
      } else if (typeof payload.confirmation_id === 'string') {
        this.issue({
          confirmationId: payload.confirmation_id,
          stage: toolName === 'place_order' ? 'second' : 'first',
          issuedAtUserTurn: this.turn,
          ...(typeof payload.total === 'number' ? { total: payload.total } : {}),
          ...(typeof payload.expires_at === 'string' ? { expiresAt: payload.expires_at } : {}),
        });
      }
    }
  }

  private issue(pending: PendingConfirmation): void {
    this.issuedAt.set(pending.confirmationId, pending.issuedAtUserTurn);
    this.pendingState = pending;
  }

  private replay(message: ModelMessage): void {
    if (message.role === 'user') {
      // A blank message is not a reply.
      if (messageText(message)) this.turn += 1;
      return;
    }
    if (message.role !== 'tool') return;
    for (const part of message.content) {
      if (part.type === 'tool-result' && part.output.type === 'json') {
        this.observe(part.toolName, part.output.value);
      }
    }
  }
}
