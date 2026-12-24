import {
  DEFAULT_HIGH_VALUE_THRESHOLD,
  checkMaxTotal,
  checkProfileBudget,
  isHighValue,
} from './budget.js';
import {
  DEFAULT_CONFIRMATION_TTL_MS,
  InMemoryConfirmationStore,
  computeCartStateHash,
  issueConfirmationToken,
  verifyConfirmationToken,
  type ConfirmationFailureCode,
  type ConfirmationPhase,
  type ConfirmationStore,
} from './confirmation.js';
import type {
  DomainRule,
  GuardCartLine,
  GuardCartSnapshot,
  GuardDecision,
  GuardStage,
  GuardStatus,
  GuardUserPolicy,
  GuardViolation,
  GuardWarning,
  RuleContext,
} from './types.js';

export interface GuardEngineConfig {
  rules?: DomainRule[];
  /** Defaults to an in-memory store. Use a persistent one in production. */
  store?: ConfirmationStore;
  highValueThreshold?: number;
  confirmationTtlMs?: number;
  /** Clock in epoch milliseconds. */
  now?: () => number;
}

export interface AddInput {
  user: GuardUserPolicy;
  /** The cart as it would be after the addition. */
  cart: GuardCartSnapshot;
  candidate?: GuardCartLine;
}

export interface PreviewInput {
  user: GuardUserPolicy;
  cart: GuardCartSnapshot;
  acknowledgeOverBudget?: boolean;
}

export interface PlaceInput {
  user: GuardUserPolicy;
  cart: GuardCartSnapshot;
  confirmationToken?: string | null;
}

export interface ParticipantAddInput {
  participant: GuardUserPolicy;
  /** The shared cart after the addition; its total and maxTotal cover everyone. */
  cart: GuardCartSnapshot;
  candidate: GuardCartLine;
  /** Lines this participant already has in the shared cart. */
  participantLines?: GuardCartLine[];
}

export interface GuardEngine {
  evaluateAdd(input: AddInput): Promise<GuardDecision>;
  evaluatePreview(input: PreviewInput): Promise<GuardDecision>;
  /** `allow` means the token is now spent and the caller may create exactly one order. */
  evaluatePlace(input: PlaceInput): Promise<GuardDecision>;
  /** Check one person's addition to a shared cart against their own policy. */
  evaluateParticipantAdd(input: ParticipantAddInput): Promise<GuardDecision>;
  /** Call after any cart or address change to drop outstanding tokens. */
  invalidateConfirmations(userId: string): Promise<void>;
}

const CONFIRMATION_REASONS: Record<ConfirmationFailureCode, string> = {
  CONFIRMATION_MISSING: 'No confirmation token was provided.',
  CONFIRMATION_INVALID: 'The confirmation token is unknown or has been replaced.',
  CONFIRMATION_EXPIRED: 'The confirmation token has expired.',
  CONFIRMATION_ALREADY_USED: 'The confirmation token has already been used.',
  CONFIRMATION_USER_MISMATCH: 'The confirmation token belongs to another user.',
  CONFIRMATION_CART_MISMATCH: 'The cart, prices or address changed after confirmation.',
  CONFIRMATION_PHASE_MISMATCH: 'The confirmation token is for a different step.',
};

function decision(
  status: GuardStatus,
  code: string,
  reason: string,
  extra: Partial<GuardDecision> = {},
): GuardDecision {
  return {
    status,
    allowed: status === 'allow',
    code,
    reason,
    warnings: [],
    violations: [],
    ...extra,
  };
}

function blocked(violations: GuardViolation[], warnings: GuardWarning[]): GuardDecision {
  const first = violations[0]!;
  return decision('block', first.code, first.message, {
    violations,
    warnings,
    remediation: first.remediation,
  });
}

const isAmount = (n: number): boolean => Number.isFinite(n) && n >= 0;

/** Reject inputs that would make comparisons silently pass (NaN, negative quantities). */
function integrityViolations(stage: GuardStage, user: GuardUserPolicy, cart: GuardCartSnapshot) {
  const out: GuardViolation[] = [];
  const invalid = (message: string, code = 'INVALID_CART') => out.push({ code, message });
  if (user.userId !== cart.userId) invalid('The cart does not belong to this user.');
  if (!isAmount(cart.total)) invalid('The cart total is not a valid amount.');
  if (cart.maxTotal != null && !isAmount(cart.maxTotal)) invalid('maxTotal is not a valid amount.');
  if (user.defaultBudget != null && !isAmount(user.defaultBudget)) {
    invalid('defaultBudget is not a valid amount.');
  }
  for (const { item, quantity } of cart.lines) {
    if (!Number.isInteger(quantity) || quantity <= 0 || !isAmount(item.unitPrice)) {
      invalid(`Invalid quantity or price for item ${item.id}.`);
    }
  }
  if (stage !== 'add') {
    if (cart.lines.length === 0) invalid('The cart is empty.', 'EMPTY_CART');
    if (!cart.deliveryAddress.trim()) invalid('A delivery address is required.', 'MISSING_ADDRESS');
  }
  return out;
}

export function createGuardEngine(config: GuardEngineConfig = {}): GuardEngine {
  const rules = config.rules ?? [];
  const store = config.store ?? new InMemoryConfirmationStore();
  const threshold = config.highValueThreshold ?? DEFAULT_HIGH_VALUE_THRESHOLD;
  const ttlMs = config.confirmationTtlMs ?? DEFAULT_CONFIRMATION_TTL_MS;
  const now = config.now ?? Date.now;
  if (!isAmount(threshold)) throw new RangeError('highValueThreshold must be a non-negative number');
  if (!isAmount(ttlMs)) throw new RangeError('confirmationTtlMs must be a non-negative number');

  /** Integrity checks, domain rules and the hard cap: identical at every stage. */
  function runPolicies(ctx: RuleContext) {
    const violations = integrityViolations(ctx.stage, ctx.user, ctx.cart);
    const warnings: GuardWarning[] = [];
    for (const rule of rules) {
      try {
        const outcome = rule.evaluate(ctx);
        violations.push(...(outcome.violations ?? []));
        warnings.push(...(outcome.warnings ?? []));
      } catch {
        violations.push({ code: 'RULE_ERROR', message: `Policy "${rule.name}" could not run.` });
      }
    }
    const cap = checkMaxTotal(ctx.cart.total, ctx.cart.maxTotal);
    if (cap) violations.push(cap);
    return { violations, warnings };
  }

  async function issue(
    cart: GuardCartSnapshot,
    phase: ConfirmationPhase,
    budgetAcknowledged: boolean,
  ): Promise<string> {
    const { token } = await issueConfirmationToken({
      store,
      userId: cart.userId,
      cartHash: computeCartStateHash(cart),
      phase,
      budgetAcknowledged,
      ttlMs,
      now: now(),
    });
    return token;
  }

  function tokenFailure(code: ConfirmationFailureCode, warnings: GuardWarning[]) {
    return decision('block', code, CONFIRMATION_REASONS[code], {
      warnings,
      remediation: 'Preview the order again and ask the user to confirm.',
    });
  }

  function overBudget(violation: GuardViolation, warnings: GuardWarning[]) {
    return decision('require_confirmation', violation.code, violation.message, {
      warnings,
      violations: [violation],
      remediation: violation.remediation,
    });
  }

  function addDecision(ctx: RuleContext, budgetTotal: number): GuardDecision {
    const { violations, warnings } = runPolicies(ctx);
    if (violations.length) return blocked(violations, warnings);
    const soft = checkProfileBudget(budgetTotal, ctx.user.defaultBudget);
    if (soft) warnings.push({ code: soft.code, message: soft.message });
    return decision('allow', 'ALLOWED', 'The item can be added.', { warnings });
  }

  return {
    async evaluateAdd({ user, cart, candidate }) {
      return addDecision({ stage: 'add', user, cart, candidate }, cart.total);
    },

    async evaluateParticipantAdd({ participant, cart, candidate, participantLines = [] }) {
      // Rules see only this participant's lines, so their policy is not applied to others' items.
      const lines = [...participantLines, candidate];
      const own = { ...cart, userId: participant.userId, lines };
      const share = lines.reduce((sum, l) => sum + l.item.unitPrice * l.quantity, 0);
      return addDecision({ stage: 'add', user: participant, cart: own, candidate }, share);
    },

    async evaluatePreview({ user, cart, acknowledgeOverBudget }) {
      const { violations, warnings } = runPolicies({ stage: 'preview', user, cart });
      if (violations.length) return blocked(violations, warnings);
      const acknowledged = acknowledgeOverBudget === true;
      const soft = checkProfileBudget(cart.total, user.defaultBudget, acknowledged);
      if (soft) return overBudget(soft, warnings);
      if (isHighValue(cart.total, threshold)) {
        warnings.push({
          code: 'HIGH_VALUE_ORDER',
          message: `Orders over ${threshold} need a second confirmation.`,
        });
      }
      const overProfile = user.defaultBudget != null && cart.total > user.defaultBudget;
      const confirmationToken = await issue(cart, 'preview', acknowledged && overProfile);
      return decision('allow', 'PREVIEW_READY', 'Ask the user to confirm this order.', {
        warnings,
        confirmationToken,
      });
    },

    async evaluatePlace({ user, cart, confirmationToken }) {
      const { violations, warnings } = runPolicies({ stage: 'place', user, cart });
      if (violations.length) return blocked(violations, warnings);

      const verified = await verifyConfirmationToken({
        store,
        token: confirmationToken,
        userId: user.userId,
        cartHash: computeCartStateHash(cart),
        now: now(),
      });
      if (!verified.ok) return tokenFailure(verified.code, warnings);
      const { record } = verified;

      // The profile budget may have been lowered since the preview.
      const soft = checkProfileBudget(cart.total, user.defaultBudget, record.budgetAcknowledged);
      if (soft) return overBudget(soft, warnings);

      // Atomic: of two concurrent calls with one token, only one gets past here.
      if (!(await store.consume(record.tokenHash, now()))) {
        return tokenFailure('CONFIRMATION_ALREADY_USED', warnings);
      }

      if (record.phase === 'preview' && isHighValue(cart.total, threshold)) {
        const token = await issue(cart, 'reconfirm', record.budgetAcknowledged);
        return decision(
          'require_reconfirmation',
          'HIGH_VALUE_RECONFIRM_REQUIRED',
          `Total ${cart.total} is over ${threshold}. Nothing has been placed.`,
          {
            warnings,
            confirmationToken: token,
            remediation: 'Ask the user to confirm once more, then place with the new token.',
          },
        );
      }
      return decision('allow', 'ORDER_APPROVED', 'The order is confirmed.', { warnings });
    },

    async invalidateConfirmations(userId) {
      await store.revokeForUser(userId);
    },
  };
}
