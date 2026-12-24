import type { GuardDecision, GuardViolation, GuardWarning } from '@haanji/guard';

export interface CommerceErrorOptions {
  remediation?: string;
  violations?: GuardViolation[];
  warnings?: GuardWarning[];
  details?: Record<string, unknown>;
}

/** An expected refusal. `code`, `message` and `remediation` are safe to show to users and agents. */
export class CommerceError extends Error {
  override readonly name = 'CommerceError';
  readonly remediation?: string;
  readonly violations: GuardViolation[];
  readonly warnings: GuardWarning[];
  readonly details: Record<string, unknown>;

  constructor(
    readonly code: string,
    message: string,
    options: CommerceErrorOptions = {},
  ) {
    super(message);
    this.remediation = options.remediation;
    this.violations = options.violations ?? [];
    this.warnings = options.warnings ?? [];
    this.details = options.details ?? {};
  }

  toJSON() {
    const { code, message, remediation, violations, warnings, details } = this;
    return { code, message, remediation, violations, warnings, details };
  }
}

export const invalid = (message: string): CommerceError =>
  new CommerceError('VALIDATION_ERROR', message);

/** Turn a guard refusal into an error. */
export function fromDecision(
  decision: GuardDecision,
  details?: Record<string, unknown>,
): CommerceError {
  const remediation =
    decision.code === 'MISSING_ADDRESS'
      ? 'Ask the user to save a delivery address in their profile, then preview again.'
      : decision.remediation;
  return new CommerceError(decision.code, decision.reason, {
    remediation,
    violations: decision.violations,
    warnings: decision.warnings,
    details,
  });
}
