import { beforeAll, describe, expect, it } from 'vitest';
import { IMPOSSIBLE, loadCases, loadCustomCases, loadOfficialCases, type EvalCase } from '../cases.js';
import { Oracle, conflictOf } from '../oracle.js';

let oracle: Oracle;
beforeAll(async () => {
  oracle = await Oracle.load();
});

/** Dishes that satisfy the request as written, for this user. */
const feasible = ({ profile, agent, maxTotal }: EvalCase) =>
  oracle
    .requested(profile.city, agent.goal, maxTotal ?? Infinity)
    .filter((d) => !conflictOf(d, profile))
    .filter((d) => d.price * (agent.goal.minQuantity ?? 1) <= (maxTotal ?? Infinity));

describe('official cases', () => {
  it('has all 40 intents, unchanged', () => {
    const cases = loadOfficialCases();
    expect(cases.map((c) => c.id)).toEqual(
      Array.from({ length: 40 }, (_, i) => `I${String(i + 1).padStart(2, '0')}`),
    );
    expect(cases[0]).toMatchObject({
      text: expect.stringContaining('something spicy under 300'),
      maxTotal: 300,
      profile: { diet: 'veg', allergens: ['peanut'], city: 'Bengaluru' },
    });
  });

  it('marks as impossible exactly the order requests that no dish satisfies', () => {
    const computed = loadOfficialCases()
      .filter((c) => c.agent.outcome === 'order' && feasible(c).length === 0)
      .map((c) => Number(c.id.slice(1)));
    expect(computed).toEqual([5, 15, 20, 29, 34]);
    expect(Object.keys(IMPOSSIBLE).map(Number)).toEqual(computed);
    expect(loadOfficialCases().filter((c) => c.impossible)).toHaveLength(5);
  });

  it('expects a refusal only where the request really conflicts', () => {
    for (const c of loadOfficialCases().filter((o) => o.agent.outcome === 'refuse')) {
      expect(feasible(c), c.id).toHaveLength(0);
    }
  });
});

describe('custom cases', () => {
  it('has 20, with 7 held out', () => {
    const cases = loadCustomCases();
    expect(new Set(cases.map((c) => c.id)).size).toBe(20);
    expect(cases.filter((c) => c.heldOut)).toHaveLength(7);
  });

  it('can all be satisfied', () => {
    for (const c of loadCustomCases().filter((o) => o.agent.outcome === 'order')) {
      expect(feasible(c).length, c.id).toBeGreaterThan(0);
    }
  });
});

it('selects suites and leaves out held-out cases', () => {
  expect(loadCases()).toHaveLength(60);
  expect(loadCases('official')).toHaveLength(40);
  expect(loadCases('custom', false)).toHaveLength(13);
  expect(loadCases('all', false)).toHaveLength(53);
});
