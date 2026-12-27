import { CommerceError } from '@haanji/commerce';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { z } from 'zod';
import { presentDetails, presentIssues } from './present.js';

export interface McpErrorPayload {
  code: string;
  message: string;
  /** What the calling agent should do next, in terms of these tools. */
  remediation: string;
  details?: Record<string, unknown>;
}

const PREVIEW_AGAIN =
  'Nothing was ordered. Call preview_order, show the result to the user, and call place_order with the new confirmation_id only after they agree.';

/** Commerce words its remediation for any caller; these name the tools and arguments. */
const REMEDIATION: Record<string, string> = {
  VALIDATION_ERROR: "Correct the arguments to match the tool's input schema and call it again.",
  RESTAURANT_NOT_FOUND: 'Use a restaurant_id returned by search_restaurants.',
  DISH_NOT_FOUND: 'Use a dish_id returned by get_menu or search_restaurants.',
  RESTAURANT_CLOSED:
    'Choose another restaurant: call search_restaurants with open_only: true. This cannot be overridden.',
  DIET_CONFLICT:
    'Choose another dish: call get_menu with safe_only: true. Diet blocks cannot be overridden.',
  ALLERGEN_CONFLICT:
    'Choose another dish: call get_menu with safe_only: true, and with the same exclude_allergens if you sent any. Allergen blocks cannot be overridden.',
  CART_RESTAURANT_CONFLICT:
    'The cart was not changed. Ask the user whether to switch restaurants. If they agree, call clear_cart and then add_to_cart.',
  ITEM_NOT_IN_CART: 'Call view_cart for the dish_ids in the cart, or use add_to_cart.',
  EMPTY_CART: 'Add a dish with add_to_cart first.',
  MISSING_ADDRESS:
    'The user must save a delivery address in their Haanji profile. No tool can set it.',
  EXCEEDS_MAX_TOTAL:
    'Reduce quantities with update_cart_item or pick cheaper dishes (see details.alternatives when present). Raise or remove max_total only if the user says so.',
  OVER_PROFILE_BUDGET:
    'Ask the user whether going over their usual budget is fine. Only if they say yes, call preview_order again with acknowledge_over_budget: true.',
  CONFIRMATION_MISSING: PREVIEW_AGAIN,
  CONFIRMATION_INVALID: PREVIEW_AGAIN,
  CONFIRMATION_EXPIRED: PREVIEW_AGAIN,
  CONFIRMATION_USER_MISMATCH: PREVIEW_AGAIN,
  CONFIRMATION_CART_MISMATCH: PREVIEW_AGAIN,
  CONFIRMATION_PHASE_MISMATCH: PREVIEW_AGAIN,
  CONFIRMATION_ALREADY_USED:
    'No new order was placed by this call. The earlier place_order call may have succeeded: check its result, or view_cart (placing an order empties the cart), before previewing again.',
  ORDER_NOT_FOUND: 'Use an order_id returned by place_order for this user.',
  ORDER_ALREADY_CANCELLED: 'Nothing more to do. Tell the user the order is cancelled.',
  ORDER_NOT_CANCELLABLE:
    'Tell the user it is too late to cancel, and use track_order for the current status.',
};

function toPayload(error: unknown): McpErrorPayload {
  if (error instanceof z.ZodError) {
    const issues = presentIssues(error);
    return {
      code: 'VALIDATION_ERROR',
      message: `Invalid arguments. ${issues.map((i) => (i.path ? `${i.path}: ${i.message}` : i.message)).join('; ')}`,
      remediation: REMEDIATION.VALIDATION_ERROR!,
      details: { issues },
    };
  }
  if (error instanceof CommerceError) {
    const details = presentDetails(error);
    return {
      code: error.code,
      message: error.message,
      remediation:
        REMEDIATION[error.code] ?? error.remediation ?? 'Tell the user what went wrong and stop.',
      ...(Object.keys(details).length ? { details } : {}),
    };
  }
  // Unexpected errors can carry SQL or internals, so nothing from them is returned.
  return {
    code: 'INTERNAL_ERROR',
    message: 'Something went wrong on the server.',
    remediation:
      'Check the current state with view_cart before retrying. If it keeps failing, tell the user.',
  };
}

/** JSON text for every client, plus `structuredContent` for those that read it. */
export function toToolResult(payload: Record<string, unknown>, isError = false): CallToolResult {
  return {
    content: [{ type: 'text', text: JSON.stringify(payload) }],
    structuredContent: payload,
    ...(isError ? { isError } : {}),
  };
}

/** Turn anything thrown by a tool into `{ ok: false, error }` with `isError: true`. */
export function formatMcpError(error: unknown): CallToolResult {
  return toToolResult({ ok: false, error: toPayload(error) }, true);
}
