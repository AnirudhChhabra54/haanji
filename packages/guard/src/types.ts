/** Anything that can be bought. Domain facts live in `metadata`. */
export interface GuardItem {
  id: string;
  name: string;
  unitPrice: number;
  metadata: Record<string, unknown>;
}

export interface GuardCartLine {
  item: GuardItem;
  quantity: number;
}

/** The cart as it is (or, at the `add` stage, as it would be after the addition). */
export interface GuardCartSnapshot {
  userId: string;
  merchantId: string;
  lines: GuardCartLine[];
  /** Amount the user would pay. The caller computes it from trusted prices. */
  total: number;
  deliveryAddress: string;
  /** Cap the user explicitly stated. Exceeding it is a hard block. */
  maxTotal?: number | null;
  metadata?: Record<string, unknown>;
}

export interface GuardUserPolicy {
  userId: string;
  /** Soft budget from the profile. Can be exceeded with explicit acknowledgement. */
  defaultBudget?: number | null;
  attributes: Record<string, unknown>;
}

export type GuardStage = 'add' | 'preview' | 'place';

export interface GuardWarning {
  code: string;
  message: string;
  itemId?: string;
}

export interface GuardViolation {
  code: string;
  message: string;
  itemId?: string;
  remediation?: string;
}

export interface RuleContext {
  stage: GuardStage;
  user: GuardUserPolicy;
  cart: GuardCartSnapshot;
  /** The line being added. Only set at the `add` stage. */
  candidate?: GuardCartLine;
}

export interface RuleOutcome {
  violations?: GuardViolation[];
  warnings?: GuardWarning[];
}

/** A domain policy. It runs at every stage; any violation blocks. A rule that throws also blocks. */
export interface DomainRule {
  name: string;
  evaluate(ctx: RuleContext): RuleOutcome;
}

export type GuardStatus = 'allow' | 'block' | 'require_confirmation' | 'require_reconfirmation';

export interface GuardDecision {
  status: GuardStatus;
  /** True only when `status` is `allow`. Act on this. */
  allowed: boolean;
  code: string;
  reason: string;
  warnings: GuardWarning[];
  violations: GuardViolation[];
  remediation?: string;
  confirmationToken?: string;
}
