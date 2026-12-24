import { describe, expect, it } from 'vitest';
import { createGuardEngine } from '../engine.js';
import type { DomainRule, GuardCartLine, GuardCartSnapshot, GuardUserPolicy } from '../types.js';

const prescription: DomainRule = {
  name: 'prescription',
  evaluate: ({ user, cart }) => ({
    violations: cart.lines
      .filter((l) => l.item.metadata.rxRequired === true)
      .filter((l) => !(user.attributes.prescriptions as string[]).includes(l.item.id))
      .map((l) => ({
        code: 'PRESCRIPTION_REQUIRED',
        message: `${l.item.name} needs a prescription.`,
        itemId: l.item.id,
      })),
  }),
};

const ageGate: DomainRule = {
  name: 'age-gate',
  evaluate: ({ user, cart }) => ({
    violations: cart.lines
      .filter((l) => Number(l.item.metadata.minAge ?? 0) > Number(user.attributes.age))
      .map((l) => ({ code: 'AGE_RESTRICTED', message: `${l.item.name} is age restricted.` })),
  }),
};

const interaction: DomainRule = {
  name: 'interaction',
  evaluate: ({ cart }) => {
    const ids = new Set(cart.lines.map((l) => l.item.id));
    return ids.has('warfarin') && ids.has('aspirin')
      ? { warnings: [{ code: 'DRUG_INTERACTION', message: 'Check with a pharmacist.' }] }
      : {};
  },
};

const line = (id: string, metadata: Record<string, unknown> = {}): GuardCartLine => ({
  item: { id, name: id, unitPrice: 100, metadata },
  quantity: 1,
});

const cartOf = (...lines: GuardCartLine[]): GuardCartSnapshot => ({
  userId: 'patient',
  merchantId: 'pharmacy-1',
  lines,
  total: lines.length * 100,
  deliveryAddress: '1 Clinic Road',
});

const patient: GuardUserPolicy = {
  userId: 'patient',
  attributes: { age: 30, prescriptions: ['warfarin'] },
};
const teen: GuardUserPolicy = { userId: 'teen', attributes: { age: 15, prescriptions: [] } };

const guard = createGuardEngine({ rules: [prescription, ageGate, interaction] });

describe('pharmacy plugin', () => {
  it('blocks a prescription item at every stage', async () => {
    const cart = cartOf(line('antibiotic', { rxRequired: true }));
    for (const result of [
      await guard.evaluateAdd({ user: patient, cart }),
      await guard.evaluatePreview({ user: patient, cart }),
      await guard.evaluatePlace({ user: patient, cart }),
    ]) {
      expect(result.code).toBe('PRESCRIPTION_REQUIRED');
    }
  });

  it('warns about interactions and completes the order', async () => {
    const cart = cartOf(line('warfarin', { rxRequired: true }), line('aspirin'));
    const preview = await guard.evaluatePreview({ user: patient, cart });
    expect(preview.warnings.map((w) => w.code)).toContain('DRUG_INTERACTION');
    const placed = await guard.evaluatePlace({
      user: patient,
      cart,
      confirmationToken: preview.confirmationToken,
    });
    expect(placed.allowed).toBe(true);
  });

  it("applies a participant's own policy to their own lines only", async () => {
    const hosts = line('warfarin', { rxRequired: true });
    const ok = line('plasters');
    const allowed = await guard.evaluateParticipantAdd({
      participant: teen,
      cart: cartOf(hosts, ok),
      candidate: ok,
    });
    expect(allowed.allowed).toBe(true);

    const restricted = line('nicotine-gum', { minAge: 18 });
    const refused = await guard.evaluateParticipantAdd({
      participant: teen,
      cart: cartOf(hosts, restricted),
      candidate: restricted,
    });
    expect(refused.code).toBe('AGE_RESTRICTED');
  });

  it('fails closed when a rule throws', async () => {
    const broken = createGuardEngine({
      rules: [
        {
          name: 'broken',
          evaluate: () => {
            throw new Error('boom');
          },
        },
      ],
    });
    const result = await broken.evaluatePreview({ user: patient, cart: cartOf(line('x')) });
    expect(result).toMatchObject({ allowed: false, code: 'RULE_ERROR' });
  });
});
