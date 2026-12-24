import type { GuardViolation } from './types.js';

export const DEFAULT_HIGH_VALUE_THRESHOLD = 2000;

/** Explicit user-stated cap. Never overridable. */
export function checkMaxTotal(total: number, maxTotal?: number | null): GuardViolation | null {
  if (maxTotal == null || total <= maxTotal) return null;
  return {
    code: 'EXCEEDS_MAX_TOTAL',
    message: `Total ${total} exceeds the stated maximum of ${maxTotal}.`,
    remediation: 'Remove items, reduce quantities or choose cheaper alternatives.',
  };
}

/** Soft profile budget. Passes once the user has explicitly accepted going over. */
export function checkProfileBudget(
  total: number,
  defaultBudget?: number | null,
  acknowledgeOverBudget = false,
): GuardViolation | null {
  if (defaultBudget == null || total <= defaultBudget || acknowledgeOverBudget === true) return null;
  return {
    code: 'OVER_PROFILE_BUDGET',
    message: `Total ${total} is over the profile budget of ${defaultBudget}.`,
    remediation:
      'Ask the user. Only if they accept going over, preview again with acknowledgeOverBudget: true.',
  };
}

/** Strictly above the threshold: an order exactly at it needs one confirmation. */
export function isHighValue(total: number, threshold = DEFAULT_HIGH_VALUE_THRESHOLD): boolean {
  return total > threshold;
}
