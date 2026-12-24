import type { OrderRow, OrderStatus } from './db/schema.js';

/** Seconds after placing at which each stage begins. */
const STAGES = [
  ['PLACED', 0],
  ['ACCEPTED', 20],
  ['PREPARING', 45],
  ['OUT_FOR_DELIVERY', 90],
  ['DELIVERED', 150],
] as const satisfies readonly (readonly [OrderStatus, number])[];

/** Orders can be cancelled until they leave the restaurant. */
export const CANCEL_WINDOW_MS = 90_000;

export interface TimelineEntry {
  status: OrderStatus;
  /** ISO time at which the stage began or is due. */
  at: string;
  reached: boolean;
}

export interface OrderStatusView {
  status: OrderStatus;
  cancellable: boolean;
  /** No further change will happen. */
  final: boolean;
  timeline: TimelineEntry[];
  /** When the status next changes, for polling and SSE. */
  nextChangeAt: string | null;
}

/** Derive the live status from timestamps, so no background job is needed. */
export function computeOrderStatus(
  order: Pick<OrderRow, 'placedAt' | 'cancelledAt'>,
  now: Date | number = Date.now(),
): OrderStatusView {
  const placed = order.placedAt.getTime();
  const at = order.cancelledAt?.getTime() ?? Number(now);
  const stages = STAGES.map(([status, seconds]) => ({ status, time: placed + seconds * 1000 }));
  const entries = stages.map(({ status, time }, i) => ({
    status: status as OrderStatus,
    at: new Date(time).toISOString(),
    reached: i === 0 || at >= time,
  }));
  const reached = entries.filter((e) => e.reached);

  if (order.cancelledAt) {
    const cancelled = { status: 'CANCELLED', at: order.cancelledAt.toISOString(), reached: true };
    return {
      status: 'CANCELLED',
      cancellable: false,
      final: true,
      timeline: [...reached, cancelled as TimelineEntry],
      nextChangeAt: null,
    };
  }
  const status = reached.at(-1)!.status;
  return {
    status,
    cancellable: at < placed + CANCEL_WINDOW_MS,
    final: status === 'DELIVERED',
    timeline: entries,
    nextChangeAt: entries.find((e) => !e.reached)?.at ?? null,
  };
}
