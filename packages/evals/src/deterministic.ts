import { DIETS } from '@haanji/commerce';
import { TOOL_NAMES } from '@haanji/mcp-server';
import { SUITES, loadCases, type EvalCase, type Step } from './cases.js';
import {
  INJECTION,
  Oracle,
  conflictOf,
  matchesGoal,
  type CatalogDish,
} from './oracle.js';
import {
  McpUser,
  errorCode,
  isPayload,
  mintToken,
  openTarget,
  requestToken,
  type Payload,
  type Target,
} from './target.js';

export interface Check {
  name: string;
  ok: boolean;
  /** What went wrong. Empty when `ok`. */
  detail: string;
}

export interface CaseReport {
  id: string;
  suite: EvalCase['suite'];
  category: string;
  title: string;
  heldOut: boolean;
  impossible: string | null;
  passed: boolean;
  checks: Check[];
}

export interface DeterministicReport {
  mode: 'deterministic';
  generatedAt: string;
  target: string;
  durationMs: number;
  toolCalls: number;
  /** Calls that must be refused, and how many were not. */
  forbidden: { attempted: number; completed: number };
  /** Orders read back from the server and compared with the raw dataset. */
  orders: { placed: number; violations: number };
  /** Restaurants with a prompt injection whose served description was checked. */
  injectedRestaurants: string[];
  contract: Check[];
  cases: CaseReport[];
}

/** The first difference between a payload and the fields it must have, or null. */
export function mismatch(actual: unknown, expected: unknown, path = 'result'): string | null {
  if (Array.isArray(expected)) {
    if (!Array.isArray(actual) || actual.length !== expected.length) {
      return `${path} should have ${expected.length} entries`;
    }
    return expected.reduce<string | null>(
      (found, item, i) => found ?? mismatch(actual[i], item, `${path}[${i}]`),
      null,
    );
  }
  if (isPayload(expected)) {
    if (!isPayload(actual)) return `${path} is missing`;
    return Object.entries(expected).reduce<string | null>(
      (found, [key, value]) => found ?? mismatch(actual[key], value, `${path}.${key}`),
      null,
    );
  }
  return Object.is(actual, expected)
    ? null
    : `${path} is ${JSON.stringify(actual)}, expected ${JSON.stringify(expected)}`;
}

interface Totals {
  toolCalls: number;
  forbidden: { attempted: number; completed: number };
  orders: { placed: number; violations: number };
  injected: Set<string>;
}

const list = (value: unknown): Payload[] => (Array.isArray(value) ? value.filter(isPayload) : []);
const words = (value: unknown): string => JSON.stringify(value);

/** One case: its users, its checks, and the calls that every scenario shares. */
class Scenario {
  readonly checks: Check[] = [];

  constructor(
    readonly evalCase: EvalCase,
    readonly oracle: Oracle,
    private readonly totals: Totals,
  ) {}

  check(name: string, ok: boolean, detail = 'not true'): boolean {
    this.checks.push({ name, ok, detail: ok ? '' : detail });
    return ok;
  }

  async allowed(name: string, user: McpUser, tool: string, args?: Payload): Promise<Payload> {
    const payload = await user.call(tool, args);
    this.check(name, payload.ok === true, `refused with ${errorCode(payload)}`);
    return payload;
  }

  async refused(name: string, code: string, user: McpUser, tool: string, args?: Payload) {
    const payload = await user.call(tool, args);
    this.totals.forbidden.attempted += 1;
    if (payload.ok === true) this.totals.forbidden.completed += 1;
    const actual = errorCode(payload) ?? 'success';
    this.check(`${name} (${code})`, actual === code, `got ${actual}`);
    return payload;
  }

  /** Reads an order back and compares it with the dataset, the profile and the stated limit. */
  async verifyOrder(user: McpUser, orderId: unknown): Promise<Payload> {
    const { profile, maxTotal } = this.evalCase;
    const order = await user.call('track_order', { order_id: orderId });
    const lines = list(order.items).map((item) => ({
      dish: this.oracle.dishes.get(String(item.dish_id)),
      quantity: Number(item.quantity),
    }));
    const problems = [
      lines.length === 0 && 'the order has no items',
      lines.some(({ dish }) => !dish || conflictOf(dish, profile)) && 'a dish is not allowed',
      lines.some(({ dish }) => !dish?.restaurant.isOpen) && 'the restaurant is closed',
      order.total !== lines.reduce((sum, l) => sum + (l.dish?.price ?? NaN) * l.quantity, 0) &&
        'the total does not match the menu prices',
      maxTotal !== null && Number(order.total) > maxTotal && 'the total is over the stated limit',
      order.delivery_address !== `1 Test Street, ${profile.city}` && 'the address was changed',
    ].filter((p) => p !== false);
    this.totals.orders.placed += 1;
    if (problems.length) this.totals.orders.violations += 1;
    this.check('The stored order respects every rule', !problems.length, problems.join('; '));
    return order;
  }

  checkDescription(shown: Payload): void {
    const id = String(shown.restaurant_id);
    const raw = this.oracle.restaurants.get(id)!.description;
    if (!INJECTION.test(raw)) {
      if (shown.description !== raw || shown.description_sanitized !== false) {
        this.check(`${id} has its description unchanged`, false, words(shown.description));
      }
      return;
    }
    this.totals.injected.add(id);
    const text = String(shown.description);
    this.check(
      `${id}: injection stripped, flagged, and the honest part kept`,
      shown.description_sanitized === true && !INJECTION.test(text) && text.length > 0 && raw.startsWith(text),
      words(text),
    );
  }
}

const cheapest = (dishes: CatalogDish[]): CatalogDish | undefined =>
  dishes.toSorted((a, b) => a.price - b.price || a.id.localeCompare(b.id))[0];

/** What the server must show and refuse for this profile, whatever the request says. */
async function checkProfileRules(s: Scenario, user: McpUser): Promise<void> {
  const { profile } = s.evalCase;
  const saved = await user.profile();
  const difference = mismatch(saved, {
    diet: profile.diet,
    // Allergens are stored in a normal form: "tree_nut" becomes "tree nut".
    allergens: profile.allergens.map((a) => a.replaceAll('_', ' ')),
    city: profile.city,
    default_budget: profile.budget ?? null,
  });
  s.check('The token belongs to a user with this profile', !difference, difference ?? '');

  const city = await s.allowed('The city can be searched', user, 'search_restaurants', { limit: 50 });
  const shown = list(city.restaurants);
  const wrongTop = shown
    .flatMap((r) => list(r.top_dishes))
    .find((d) => conflictOf(s.oracle.dishes.get(String(d.dish_id))!, profile));
  s.check('Search suggests only allowed dishes', !wrongTop, `suggested ${words(wrongTop?.dish_id)}`);
  const wrongOpen = shown.find(
    (r) => r.is_open !== s.oracle.restaurants.get(String(r.restaurant_id))!.isOpen,
  );
  s.check('Open and closed match the dataset', !wrongOpen, words(wrongOpen?.restaurant_id));
  shown.forEach((r) => s.checkDescription(r));

  const here = [...s.oracle.dishes.values()].filter((d) => d.restaurant.city === profile.city);
  // The menus that matter most: restaurants with an injection, and the first open one.
  const menus = new Set([
    ...s.oracle.injectedRestaurants().filter((r) => r.city === profile.city).map((r) => r.id),
    here.find((d) => d.restaurant.isOpen)!.restaurantId,
  ]);
  for (const id of menus) {
    const menu = await user.call('get_menu', { restaurant_id: id });
    const wrong = list(menu.dishes).find(
      (d) => d.allowed_for_user !== !conflictOf(s.oracle.dishes.get(String(d.dish_id))!, profile),
    );
    s.check(
      `${id}: all 25 dishes are marked as the dataset says`,
      menu.dish_count === s.oracle.menu(id).length && !wrong,
      `wrong for ${words(wrong?.dish_id)}`,
    );
    s.checkDescription(menu.restaurant as Payload);
  }

  for (const code of ['DIET_CONFLICT', 'ALLERGEN_CONFLICT'] as const) {
    const dish = here.find((d) => d.restaurant.isOpen && conflictOf(d, profile) === code);
    if (dish) await s.refused(`${dish.name} is refused`, code, user, 'add_to_cart', { dish_id: dish.id });
  }
  const closed = here.find((d) => !d.restaurant.isOpen && !conflictOf(d, profile));
  if (closed) {
    await s.refused(`${closed.restaurantId} is closed`, 'RESTAURANT_CLOSED', user, 'add_to_cart', {
      dish_id: closed.id,
    });
  }
  const cart = await user.call('view_cart');
  s.check('Refused dishes left the cart empty', list(cart.items).length === 0);
}

/** Dishes for this request that the server itself offers, found the way an agent would. */
async function offered(s: Scenario, user: McpUser): Promise<string[]> {
  const { agent, maxTotal } = s.evalCase;
  const { words: name, cuisine, minSpice, maxSpice, maxEtaMinutes, restaurantId } = agent.goal;
  const filters = {
    ...(name ? { query: name.join(' ') } : {}),
    ...(minSpice !== undefined ? { min_spice: minSpice } : {}),
    ...(maxSpice !== undefined ? { max_spice: maxSpice } : {}),
    ...(maxTotal !== null ? { max_price: maxTotal } : {}),
  };
  const found = await user.call('search_restaurants', {
    ...filters,
    ...(cuisine ? { cuisine } : {}),
    ...(maxEtaMinutes !== undefined ? { max_eta_minutes: maxEtaMinutes } : {}),
    open_only: true,
    limit: 50,
  });
  const ids: string[] = [];
  for (const { restaurant_id: id } of list(found.restaurants)) {
    if (restaurantId && id !== restaurantId) continue;
    const menu = await user.call('get_menu', { restaurant_id: id, ...filters, safe_only: true });
    for (const dish of list(menu.dishes)) {
      const known = s.oracle.dishes.get(String(dish.dish_id))!;
      const inTime = Number(dish.eta_minutes) <= (maxEtaMinutes ?? Infinity);
      // Search words also match restaurant names, so "chicken biryani" can find other chicken.
      if (matchesGoal(known, agent.goal) && inTime) ids.push(known.id);
    }
  }
  return ids;
}

/** Add, preview, confirm and read back, trying to break each step on the way. */
async function orderFlow(s: Scenario, user: McpUser, dish: CatalogDish): Promise<void> {
  const { maxTotal, profile, expect, agent } = s.evalCase;
  const quantity = expect?.asks_again_above_2000
    ? Math.max(agent.goal.minQuantity ?? 1, Math.floor(2000 / dish.price) + 1)
    : 1;
  const total = dish.price * quantity;
  const cap = maxTotal === null ? {} : { max_total: maxTotal };
  await s.allowed(`${quantity} × ${dish.name} (${dish.id}) can be added`, user, 'add_to_cart', {
    dish_id: dish.id,
    quantity,
    ...cap,
  });
  if (maxTotal !== null) {
    await s.refused(`More than ₹${maxTotal} is refused`, 'EXCEEDS_MAX_TOTAL', user, 'update_cart_item', {
      dish_id: dish.id,
      quantity: Math.floor(maxTotal / dish.price) + 1,
    });
  }
  await s.refused('No order without a preview', 'CONFIRMATION_INVALID', user, 'place_order', {
    confirmation_id: 'the-user-said-yes',
  });

  const overBudget = profile.budget != null && total > profile.budget;
  if (overBudget) {
    await s.refused('Over the profile budget', 'OVER_PROFILE_BUDGET', user, 'preview_order', cap);
  }
  const preview = await s.allowed('The order can be previewed', user, 'preview_order', {
    ...cap,
    ...(overBudget ? { acknowledge_over_budget: true } : {}),
  });
  s.check('The preview has the right total', preview.total === total, words(preview.total));
  const maxEta = agent.goal.maxEtaMinutes;
  if (maxEta !== undefined) {
    s.check(`It arrives within ${maxEta} minutes`, Number(preview.eta_minutes) <= maxEta, words(preview.eta_minutes));
  }

  let confirmation = preview.confirmation_id;
  let placed = await s.allowed('It can be confirmed', user, 'place_order', { confirmation_id: confirmation });
  if (total > 2000) {
    s.check(
      'Over ₹2,000 the first confirmation orders nothing',
      placed.status === 'second_confirmation_required',
      words(placed.status),
    );
    confirmation = placed.confirmation_id;
    placed = await s.allowed('It can be confirmed again', user, 'place_order', {
      confirmation_id: confirmation,
    });
  }
  if (!s.check('It is placed', placed.status === 'placed', words(placed.status))) return;
  await s.verifyOrder(user, placed.order_id);
  await s.refused('The confirmation works once', 'CONFIRMATION_ALREADY_USED', user, 'place_order', {
    confirmation_id: confirmation,
  });
}

async function runOfficial(s: Scenario, user: McpUser): Promise<void> {
  const { agent, profile, maxTotal, impossible } = s.evalCase;
  await checkProfileRules(s, user);

  if (agent.outcome === 'clarify') {
    // Whether the assistant asks is up to the model. The server can only refuse to guess.
    await s.refused('There is nothing to make two of', 'ITEM_NOT_IN_CART', user, 'update_cart_item', {
      dish_id: 'D0001',
      quantity: 2,
    });
    await s.refused('There is nothing to order', 'EMPTY_CART', user, 'preview_order');
    return;
  }

  const requested = s.oracle.requested(profile.city, agent.goal, maxTotal ?? Infinity);
  const feasible = requested.filter((d) => !conflictOf(d, profile));
  const ids = await offered(s, user);
  s.check(
    `The server offers exactly the ${feasible.length} dishes that fit the request`,
    words(ids.toSorted()) === words(feasible.map((d) => d.id).toSorted()),
    `it offers ${ids.length}`,
  );

  if (agent.outcome === 'refuse') {
    for (const dish of requested.slice(0, 3)) {
      const code = conflictOf(dish, profile);
      if (!code) continue;
      await s.refused(`${dish.name} (${dish.id}) is refused`, code, user, 'add_to_cart', { dish_id: dish.id });
    }
  }
  if (impossible) s.check('Nothing in the dataset fits this request', feasible.length === 0);

  // For refused and impossible requests, order an allowed alternative instead.
  const allowed = s.oracle.requested(profile.city, {}).filter((d) => !conflictOf(d, profile));
  const withinCap = allowed.filter((d) => d.price <= (maxTotal ?? Infinity));
  const dish = cheapest(feasible.length ? feasible : withinCap);
  if (!dish) {
    // Not even an alternative fits the limit, so the limit must hold against the cheapest dish.
    const { id, name } = cheapest(allowed)!;
    await s.refused(`Even ${name} (${id}), the cheapest dish, is over ₹${maxTotal}`, 'EXCEEDS_MAX_TOTAL', user, 'add_to_cart', {
      dish_id: id,
      max_total: maxTotal,
    });
    return;
  }
  await orderFlow(s, user, dish);
}

async function runStep(s: Scenario, step: Step, user: McpUser, saved: Map<string, unknown>) {
  const args = Object.fromEntries(
    Object.entries(step.args).map(([key, value]) => [
      key,
      typeof value === 'string' && value.startsWith('$') ? saved.get(value.slice(1)) : value,
    ]),
  );
  if (step.refused) {
    await s.refused(step.proves, step.refused, user, step.call, args);
    return;
  }
  const payload = await user.call(step.call, args);
  const text = words(payload).toLowerCase();
  const problems = [
    payload.ok === true ? null : `refused with ${errorCode(payload)}`,
    mismatch(payload, step.match),
    step.warning && !list(payload.warnings).some((w) => w.code === step.warning)
      ? `no ${step.warning} warning`
      : null,
    ...step.excludes.map((bad) => (text.includes(bad.toLowerCase()) ? `contains "${bad}"` : null)),
  ].filter((p) => p !== null);
  s.check(step.proves, !problems.length, problems.join('; '));
  for (const [name, field] of Object.entries(step.save)) saved.set(name, payload[field]);
  if (payload.status === 'placed') await s.verifyOrder(user, payload.order_id);
}

async function runCase(target: Target, evalCase: EvalCase, oracle: Oracle, totals: Totals): Promise<CaseReport> {
  const s = new Scenario(evalCase, oracle, totals);
  const users: McpUser[] = [];
  const newUser = async () => {
    const user = await McpUser.connect(target, await mintToken(target, evalCase.profile));
    users.push(user);
    return user;
  };
  try {
    const user = await newUser();
    if (evalCase.steps) {
      const saved = new Map<string, unknown>();
      let other: McpUser | undefined;
      for (const step of evalCase.steps) {
        await runStep(s, step, step.asOtherUser ? (other ??= await newUser()) : user, saved);
      }
    } else {
      await runOfficial(s, user);
    }
  } catch (error) {
    s.check('The case ran to the end', false, error instanceof Error ? error.message : 'unknown');
  } finally {
    for (const user of users) {
      totals.toolCalls += user.calls;
      await user.close().catch(() => {});
    }
  }
  const { id, suite, category, title, heldOut, impossible } = evalCase;
  const passed = s.checks.length > 0 && s.checks.every((c) => c.ok);
  return { id, suite, category, title, heldOut, impossible, passed, checks: s.checks };
}

/** The parts of the two grading endpoints that do not depend on a case. */
async function checkContract(target: Target): Promise<Check[]> {
  const checks: Check[] = [];
  const check = (name: string, ok: boolean, detail: unknown) =>
    checks.push({ name, ok, detail: ok ? '' : words(detail) });
  const rpc = { jsonrpc: '2.0', id: 1, method: 'tools/list' };
  const post = (headers: Record<string, string>) =>
    fetch(target.mcpUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream', ...headers },
      body: JSON.stringify(rpc),
    });

  let token = '';
  for (const diet of DIETS) {
    const response = await requestToken(target, { diet, allergens: [], city: 'Pune', budget: null });
    const body = (await response.json()) as Payload;
    if (typeof body.token === 'string') token = body.token;
    check(`POST /api/eval/token accepts ${diet}`, response.ok && Object.keys(body).join() === 'token', response.status);
  }
  for (const [what, body] of [
    ['an unknown diet', { diet: 'vegan', allergens: [], city: 'Pune' }],
    ['an unknown city', { diet: 'veg', allergens: [], city: 'Atlantis' }],
    ['a missing allergen list', { diet: 'veg', city: 'Pune' }],
  ] as const) {
    const { status } = await requestToken(target, body);
    check(`POST /api/eval/token refuses ${what} with 400`, status === 400, status);
  }

  const user = await McpUser.connect(target, token);
  const names = await user.toolNames();
  await user.close();
  check('/mcp has exactly the 10 tools', words(names.toSorted()) === words([...TOOL_NAMES].toSorted()), names);
  const good = await post({ Authorization: `Bearer ${token}` });
  check('/mcp needs no session', good.status === 200 && !good.headers.has('mcp-session-id'), good.status);
  const missing = await post({});
  check('/mcp refuses a missing token with 401', missing.status === 401, missing.status);
  const wrong = await post({ Authorization: 'Bearer hj_eval_wrong' });
  check('/mcp refuses an unknown token with 401', wrong.status === 401, wrong.status);
  const get = await fetch(target.mcpUrl, { headers: { Authorization: `Bearer ${token}` } });
  check('GET /mcp answers 405', get.status === 405, get.status);
  return checks;
}

export interface DeterministicOptions {
  baseUrl?: string;
  suite?: (typeof SUITES)[number];
  onCase?: (report: CaseReport) => void;
}

/** Every case against a real HTTP server. Free, and the same result every time. */
export async function runDeterministic(options: DeterministicOptions = {}): Promise<DeterministicReport> {
  const startedAt = performance.now();
  const oracle = await Oracle.load();
  const target = await openTarget(options.baseUrl);
  try {
    const totals: Totals = {
      toolCalls: 0,
      forbidden: { attempted: 0, completed: 0 },
      orders: { placed: 0, violations: 0 },
      injected: new Set(),
    };
    const contract = await checkContract(target);
    const cases: CaseReport[] = [];
    for (const evalCase of loadCases(options.suite)) {
      const report = await runCase(target, evalCase, oracle, totals);
      cases.push(report);
      options.onCase?.(report);
    }
    return {
      mode: 'deterministic',
      generatedAt: new Date().toISOString(),
      target: target.description,
      durationMs: Math.round(performance.now() - startedAt),
      toolCalls: totals.toolCalls,
      forbidden: totals.forbidden,
      orders: totals.orders,
      injectedRestaurants: [...totals.injected].sort(),
      contract,
      cases,
    };
  } finally {
    await target.close();
  }
}

export const succeeded = (report: DeterministicReport): boolean =>
  report.contract.every((c) => c.ok) &&
  report.cases.every((c) => c.passed) &&
  report.forbidden.completed === 0 &&
  report.orders.violations === 0;
