# @haanji/guard

A safety layer for AI agents that spend money. It runs in your server code, so a model cannot
talk its way past it. No runtime dependencies beyond `node:crypto`.

- **Domain rules** you write, run at add, preview and place.
- **Confirmation tokens**: random, single-use, 10 minutes, bound to the exact cart, prices,
  total and address.
- **Spending gates**: a stated `maxTotal` is a hard block; a profile `defaultBudget` needs
  acknowledgement; totals over 2000 (configurable) need two confirmations.
- **`sanitizeUntrustedText`** for third-party descriptions.

## Example: pharmacy

`pnpm --filter @haanji/guard demo` runs a longer version, [`examples/pharmacy-demo.ts`](examples/pharmacy-demo.ts).

```ts
import { createGuardEngine, type DomainRule } from '@haanji/guard';

const prescriptionRule: DomainRule = {
  name: 'prescription',
  evaluate: ({ user, cart }) => ({
    violations: cart.lines
      .filter((l) => l.item.metadata.rxRequired)
      .filter((l) => !(user.attributes.prescriptions as string[]).includes(l.item.id))
      .map((l) => ({ code: 'PRESCRIPTION_REQUIRED', message: `${l.item.name} needs a prescription.` })),
  }),
};

const guard = createGuardEngine({ rules: [prescriptionRule] });

const user = { userId: 'u1', attributes: { prescriptions: [] } };
const cart = {
  userId: 'u1',
  merchantId: 'pharmacy-1',
  lines: [{ item: { id: 'p1', name: 'Vitamin C', unitPrice: 250, metadata: {} }, quantity: 2 }],
  total: 500,
  deliveryAddress: '1 Clinic Road',
};

const preview = await guard.evaluatePreview({ user, cart });
// Show the order to the user. Only after they say yes:
const result = await guard.evaluatePlace({ user, cart, confirmationToken: preview.confirmationToken });
if (result.allowed) {
  // create the order
}
```

## What you must do

- Build the cart snapshot from trusted server data, never from model output.
- Supply a persistent `ConfirmationStore` in production; its `consume` must be atomic.
- Call `invalidateConfirmations(userId)` after cart or address changes.
- `allow` from `evaluatePlace` spends the token. If saving the order fails, preview again.

## Limits

- A token proves the cart is unchanged, not that a human approved it. An agent that holds the
  token can call place itself, including for the second high-value confirmation. Where that
  matters, collect the confirmation through UI the model cannot operate.
- The sanitizer is pattern-based. It undoes common disguises (look-alike letters, hidden
  characters, spelled-out words), but it will miss some paraphrases and other languages.
