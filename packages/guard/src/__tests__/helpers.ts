import type { GuardCartSnapshot, GuardUserPolicy } from '../types.js';

export const user: GuardUserPolicy = { userId: 'u1', attributes: {} };

export function makeCart(total = 500, over: Partial<GuardCartSnapshot> = {}): GuardCartSnapshot {
  return {
    userId: 'u1',
    merchantId: 'm1',
    lines: [{ item: { id: 'a', name: 'Item A', unitPrice: total, metadata: {} }, quantity: 1 }],
    total,
    deliveryAddress: '12 Test Road',
    ...over,
  };
}

export function fakeClock(start = 1_000_000) {
  let t = start;
  return { now: () => t, advance: (ms: number) => void (t += ms) };
}
