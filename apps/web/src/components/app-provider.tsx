'use client';

import type { CartView, OrderPreview, OrderView, PlaceOrderResult } from '@haanji/commerce';
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { ApiError, api, toBody } from '@/lib/api-client';
import type { ApiErrorBody } from '@/lib/http';
import type { PublicUser } from '@/lib/session';
import { Button, Notice } from './ui';

/** An order waiting for the user's "haan ji". */
export interface Confirmation {
  confirmationId: string;
  expiresAt: string;
  total: number;
  requiresHighValueReconfirm: boolean;
  stage: 'first' | 'second';
}

export interface DishToAdd {
  dishId: string;
  quantity: number;
}

interface Toast {
  tone: 'green' | 'red';
  text: string;
  code?: string;
}

interface App {
  /** Undefined until the first load has finished; null when signed out. */
  user: PublicUser | null | undefined;
  signIn(user: PublicUser): void;
  signOut(): Promise<void>;
  updateUser(user: PublicUser): void;

  cart: CartView | null;
  /** The last cart or preview refusal, shown on the order slip. */
  problem: ApiErrorBody | null;
  busy: boolean;
  addDishes(dishes: DishToAdd[]): Promise<boolean>;
  setQuantity(dishId: string, quantity: number): Promise<void>;
  clearCart(): Promise<void>;
  refreshCart(): Promise<void>;
  loadCheckout(cart: CartView, preview: OrderPreview | null, problem?: ApiErrorBody): void;

  confirmation: Confirmation | null;
  setConfirmation(confirmation: Confirmation | null): void;
  previewOrder(input?: { acknowledgeOverBudget?: boolean; maxTotal?: number }): Promise<void>;
  placeOrder(): Promise<void>;

  /** The order to track next to the chat. */
  activeOrderId: string | null;
  setActiveOrderId(id: string | null): void;
  /** Changes when an order is placed or finishes, to reload order history. */
  ordersVersion: number;
  ordersChanged(): void;
  toast(toast: Toast): void;
}

const AppContext = createContext<App | null>(null);

export function useApp(): App {
  const app = useContext(AppContext);
  if (!app) throw new Error('useApp needs AppProvider.');
  return app;
}

const fromPreview = (preview: OrderPreview): Confirmation => ({
  confirmationId: preview.confirmationId,
  expiresAt: preview.expiresAt,
  total: preview.cart.total,
  requiresHighValueReconfirm: preview.requiresHighValueReconfirm,
  stage: 'first',
});

export function AppProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<PublicUser | null>();
  const [cart, setCart] = useState<CartView | null>(null);
  const [problem, setProblem] = useState<ApiErrorBody | null>(null);
  const [busy, setBusy] = useState(false);
  const [confirmation, setConfirmation] = useState<Confirmation | null>(null);
  const [activeOrderId, setActiveOrderId] = useState<string | null>(null);
  const [ordersVersion, setOrdersVersion] = useState(0);
  const [toastState, setToast] = useState<Toast | null>(null);
  /** Dishes from another restaurant, waiting for the user to agree to clear the cart. */
  const [switching, setSwitching] = useState<{ dishes: DishToAdd[]; message: string } | null>(null);

  const reset = useCallback((next: PublicUser | null) => {
    setUser(next);
    setCart(null);
    setProblem(null);
    setConfirmation(null);
    setActiveOrderId(null);
    setSwitching(null);
  }, []);

  const refreshCart = useCallback(async () => {
    try {
      setCart((await api<{ cart: CartView }>('/api/cart')).cart);
    } catch (error) {
      if (error instanceof ApiError && error.status === 401) reset(null);
    }
  }, [reset]);

  useEffect(() => {
    api<{ user: PublicUser | null }>('/api/auth/me').then(
      (r) => setUser(r.user),
      () => setUser(null),
    );
  }, []);

  const email = user?.email;
  useEffect(() => {
    if (!email) return;
    void refreshCart();
    api<{ orders: OrderView[] }>('/api/orders').then(
      ({ orders }) => setActiveOrderId((id) => id ?? orders.find((o) => !o.final)?.orderId ?? null),
      () => {},
    );
    // The cart can also change from another tab or an assistant connected over /mcp.
    const onFocus = () => void refreshCart();
    window.addEventListener('focus', onFocus);
    return () => window.removeEventListener('focus', onFocus);
  }, [email, refreshCart]);

  useEffect(() => {
    if (!toastState) return;
    const timer = setTimeout(() => setToast(null), toastState.tone === 'red' ? 9000 : 4000);
    return () => clearTimeout(timer);
  }, [toastState]);

  const app = useMemo((): App => {
    const fail = (error: unknown): ApiErrorBody => {
      if (error instanceof ApiError && error.status === 401) reset(null);
      const body = toBody(error);
      setProblem(body);
      return body;
    };
    /** Any cart change cancels a waiting confirmation on the server, so drop it here as well. */
    const change = async (path: string, options: { method: string; body?: unknown }) => {
      setBusy(true);
      try {
        const { cart: next } = await api<{ cart: CartView }>(path, options);
        setCart(next);
        setConfirmation(null);
        setProblem(null);
        return null;
      } catch (error) {
        return fail(error);
      } finally {
        setBusy(false);
      }
    };

    const addDishes = async (dishes: DishToAdd[]): Promise<boolean> => {
      for (const [index, dish] of dishes.entries()) {
        const error = await change('/api/cart/items', { method: 'POST', body: dish });
        if (error?.code === 'CART_RESTAURANT_CONFLICT') {
          setProblem(null);
          setSwitching({ dishes: dishes.slice(index), message: error.message });
          return false;
        }
        if (error) {
          setToast({ tone: 'red', text: error.message, code: error.code });
          return false;
        }
      }
      setToast({ tone: 'green', text: 'Added to your cart.' });
      return true;
    };

    return {
      user,
      signIn: reset,
      signOut: async () => {
        await api('/api/auth/logout', { body: {} }).catch(() => {});
        reset(null);
      },
      updateUser: (next) => {
        setUser(next);
        setConfirmation(null);
        setProblem(null);
        void refreshCart();
      },

      cart,
      problem,
      busy,
      addDishes,
      setQuantity: async (dishId, quantity) => {
        await change(`/api/cart/items/${dishId}`, { method: 'PATCH', body: { quantity } });
      },
      clearCart: async () => {
        await change('/api/cart', { method: 'DELETE' });
      },
      refreshCart,
      loadCheckout: (next, preview, refusal) => {
        setCart(next);
        setConfirmation(preview && fromPreview(preview));
        setProblem(refusal ?? null);
      },

      confirmation,
      setConfirmation: (next) => {
        setConfirmation(next);
        setProblem(null);
      },
      previewOrder: async (input = {}) => {
        setBusy(true);
        setProblem(null);
        try {
          const { preview } = await api<{ preview: OrderPreview }>('/api/cart/preview', { body: input });
          setCart(preview.cart);
          setConfirmation(fromPreview(preview));
        } catch (error) {
          fail(error);
          setConfirmation(null);
          // A stated cap is saved even when it blocks the preview.
          void refreshCart();
        } finally {
          setBusy(false);
        }
      },
      placeOrder: async () => {
        if (!confirmation) return;
        setBusy(true);
        setProblem(null);
        try {
          const result = await api<PlaceOrderResult>('/api/orders', {
            body: { confirmationId: confirmation.confirmationId },
          });
          if (result.status === 'placed') {
            setConfirmation(null);
            setActiveOrderId(result.order.orderId);
            setOrdersVersion((v) => v + 1);
          } else {
            setConfirmation({
              confirmationId: result.confirmationId,
              expiresAt: result.expiresAt,
              total: result.total,
              requiresHighValueReconfirm: false,
              stage: 'second',
            });
          }
        } catch (error) {
          fail(error);
          setConfirmation(null);
        } finally {
          await refreshCart();
          setBusy(false);
        }
      },

      activeOrderId,
      setActiveOrderId,
      ordersVersion,
      ordersChanged: () => setOrdersVersion((v) => v + 1),
      toast: setToast,
    };
  }, [user, cart, problem, busy, confirmation, activeOrderId, ordersVersion, refreshCart, reset]);

  return (
    <AppContext value={app}>
      {children}
      {switching && (
        <Dialog onClose={() => setSwitching(null)} label="Switch restaurant">
          <h2 className="font-display text-xl font-bold">Start a new cart?</h2>
          <p className="mt-2 text-walnut">{switching.message}</p>
          <div className="mt-5 flex flex-wrap justify-end gap-2">
            <Button variant="secondary" onClick={() => setSwitching(null)}>
              Keep my cart
            </Button>
            <Button
              busy={busy}
              onClick={async () => {
                await app.clearCart();
                await app.addDishes(switching.dishes);
                setSwitching(null);
              }}
            >
              Clear it and add this
            </Button>
          </div>
        </Dialog>
      )}
      <div aria-live="polite" className="pointer-events-none fixed inset-x-4 top-20 z-50 flex justify-center">
        {toastState && (
          <div className="pointer-events-auto w-full max-w-md rounded-lg border border-line-strong bg-white shadow-lg">
            <Notice tone={toastState.tone} code={toastState.code}>
              {toastState.text}
            </Notice>
          </div>
        )}
      </div>
    </AppContext>
  );
}

/** A native modal dialog: focus stays inside it, and Escape closes it. */
export function Dialog({
  label,
  onClose,
  side,
  children,
}: {
  label: string;
  onClose(): void;
  /** Slides in from the right at full height. */
  side?: boolean;
  children: ReactNode;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  // A layout effect, because closing gives focus back to the opener only while still in the page.
  useLayoutEffect(() => {
    const dialog = ref.current;
    dialog?.showModal();
    return () => dialog?.close();
  }, []);
  return (
    <dialog
      ref={ref}
      aria-label={label}
      onCancel={(event) => {
        event.preventDefault();
        onClose();
      }}
      onClick={(event) => event.target === event.currentTarget && onClose()}
      className={
        side
          ? 'ml-auto h-dvh max-h-none w-full max-w-xl bg-canvas'
          : 'm-auto w-[calc(100%-2rem)] max-w-md rounded-xl bg-white'
      }
    >
      <div className={side ? 'min-h-full' : 'p-6'}>{children}</div>
    </dialog>
  );
}
