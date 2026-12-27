# Haanji

[Try the live demo](https://haanji-lime.vercel.app) · [Walkthrough](#visual-walkthrough) · [Run locally](#quickstart) · [Architecture](#architecture) · [Test results](#eval-results)

> “Kuch teekha mangwao, 300 ke andar, peanut mat daalna.”
>
> *Something spicy under ₹300, with no peanuts.*

Haanji takes food orders by text or voice in English and Hinglish. It searches the menu, checks your preferences and shows you the total before asking **“Haan ji, order place kar doon?”**

I wanted “add it” to mean exactly that. Haanji can fill your cart, but it waits for a separate confirmation before placing the order.

The Twiggy Genie dataset covers **120 restaurants and 3,000 dishes across six cities**. Orders and delivery are simulated. No money changes hands.

## Visual walkthrough

### 1. Start without signing up

Open [Haanji](https://haanji-lime.vercel.app) and select **Try the live demo**. You’ll get a Bengaluru profile with a vegetarian diet, a peanut allergy and sample past orders. You can change these preferences in **Profile**.

![Haanji home page with the demo button and a sample order slip](screenshots/start.png)

### 2. Say what you want

Type or tap the microphone and try **“₹300 ke andar veg chahiye, peanut bilkul nahi.”** That means vegetarian food under ₹300, with no peanuts.

Send the message to get suggestions, or choose **Add** on a dish you see. Haanji checks dishes against your preferences. Missing allergen information means the ingredient is unverified.

![Hinglish request in the chat box beside the empty order slip](screenshots/request.png)

### 3. Check the order slip

Here we selected **Add** on Pav Bhaji (Special), then **Preview order**. The slip shows ₹138, an estimated 35 minutes and the demo address.

Choose **Not yet** to stop here. **Haan ji, place order** confirms the simulated order. Orders above ₹2,000 require a second confirmation.

![Order preview showing the total, countdown and both confirmation options](screenshots/preview.png)

### 4. Find a previous meal

Open **Orders** to check status or choose **Add to cart** on a past meal. You can review it again before confirming.

![Sample delivered orders with dish names, totals and Add to cart buttons](screenshots/orders.png)

## Live demo testing

<details>
<summary>See a real Hinglish chat, the three tool calls and the ₹286 order slip</summary>

**1. Search for Chinese food.** The request “Kuch Chinese Mayn Chaiya Tha” returned three Schezwan Fried Rice options from Royal Co 19. Two had spice level 5, at ₹286 and ₹228.

![Hinglish search results showing dish IDs, prices and spice levels in the demo chat](screenshots/haanji-preview.jpg)

**2. Ask for spice level 5.** Haanji selected D0455 at ₹286. The chat and order slip agreed on the item, total and 44-minute ETA. The chat listed soy as an allergen.

![The search_restaurants, add_to_cart and preview_order calls alongside the matching ₹286 order slip and confirmation buttons](screenshots/haanji-tools.jpg)

The preview stopped at confirmation. No order was placed.

</details>

## Feature status

| Area | What works |
| --- | --- |
| Accounts and commerce | Profiles, restaurant search, menus, cart updates, order previews, cancellation and simulated tracking |
| Web assistant | Streaming replies, visible tool calls, a live cart, voice input and spoken replies |
| Ordering together | Friends join by link. Each dish is checked against the preferences of the person eating it. |
| Suggestions | Reorder past meals after fresh checks, or browse ideas based on time and the weather you select. |
| MCP | Ten tools over stateless Streamable HTTP at `/mcp`, with a revocable bearer token per user |
| Backend only | [Recommendation explanations and alternative suggestions](packages/commerce/src/negotiate.ts) are tested but haven't been connected to chat. |

[Full competition checklist with code and tests](docs/REFERENCE.md#checklist) · [Technical walkthrough](docs/WALKTHROUGH.md)

## Architecture

Haanji’s chat and external assistants use the same 10 MCP tools. The web app’s buttons call the commerce service directly. Both paths share the same cart, order checks and database.

```mermaid
flowchart LR
  user([You]) --> web[Web app<br/>chat, cart, groups]
  client([Claude Desktop, Cursor]) -->|Bearer token| mcp
  web --> agent["@haanji/agent<br/>model + turn gate"]
  web -->|buttons, REST| commerce
  agent --> mcp["@haanji/mcp-server<br/>10 tools, stateless"]
  mcp --> commerce["@haanji/commerce<br/>catalogue, carts, orders, food rules"]
  commerce --> guard["@haanji/guard<br/>rules, confirmations, sanitizer"]
  commerce --> db[(Postgres or PGlite)]
  evals["@haanji/evals"] -.->|/api/eval/token, /mcp| mcp
```

See [ARCHITECTURE.md](ARCHITECTURE.md) for the data model, confirmation flow and trade-offs.

## How confirmation works

Try replying **“haan ji”**, **“nahi”** or **“yes, but remove the drink”** after a preview. The [chat consent check](packages/agent/src/consent.ts) accepts the first, rejects the preview on the second and blocks placement on the third. “OK” alone leaves the order pending.

The commerce service checks the cart again at checkout. A confirmation is single-use, and editing the cart invalidates it. External MCP clients must ask for approval themselves. Keep tool approval enabled for `place_order`.

**Allergy limits.** The catalogue only covers selected allergens. An unlisted ingredient is unverified. Haanji cannot guarantee its absence.

## Quickstart

Use Node.js 22 and pnpm 10. Run these commands from the repository root.

```sh
cp .env.example .env
pnpm install
pnpm dev
```

Open [localhost:3000](http://localhost:3000). The first request seeds PGlite locally. Browsing, carts, orders, groups and MCP work without a model key.

For chat, add one of `GEMINI_API_KEY`, `GROQ_API_KEY`, `OPENROUTER_API_KEY` or `ANTHROPIC_API_KEY` to `.env` and restart. See [`.env.example`](.env.example) for provider settings. Groq Whisper uses `GROQ_API_KEY`. Without it, voice input depends on browser speech recognition.

The live Next.js app uses Neon Postgres with Gemini for chat and Groq as a fallback. [Deploy on Vercel](docs/DEPLOYMENT.md) for persistent data.

## Test logins

- **Demo** — Choose **Try the live demo** for an isolated account with past orders. No password required.
- **New account** — Choose **Sign up** and enter an email and a password of at least eight characters.
- **MCP** — Open **Connect AI** for client setup. For automated checks, request an isolated test token with the command below. Send it as `Authorization: Bearer <token>` to `/mcp`.

```sh
curl -X POST http://localhost:3000/api/eval/token \
  -H 'Content-Type: application/json' \
  -d '{"diet":"veg","allergens":["peanut"],"city":"Bengaluru","budget":300}'
```

## MCP tools

| Task | Tool names |
| --- | --- |
| Browse | `search_restaurants`, `get_menu` |
| Edit the cart | `add_to_cart`, `view_cart`, `update_cart_item`, `clear_cart` |
| Review and order | `preview_order`, `place_order` |
| Follow up | `track_order`, `cancel_order` |

[Endpoint contracts, tool arguments and client examples](docs/REFERENCE.md#grading-contracts)

## Eval results

| Check | Recorded result |
| --- | --- |
| Local package tests | 828 passed across six packages |
| [Deterministic MCP tests](evals/results/deterministic-latest.md) | 40/40 official cases and 20/20 custom cases passed. All 236 forbidden calls were refused. |
| [Rogue-model suite](packages/evals/src/rogue-eval.ts) | All 12 scenarios blocked in a local run across 43 calls. No unsafe orders placed. |
| [Historical Gemini run](evals/results/agent-v2.md) | 47/53 passed under the original grader. The stricter allergen check leaves 42/48 achievable cases passing on review. |

The deterministic tests call the tools directly. The Gemini run also tested whether the assistant understood the request. It predates the latest fixes. [Evaluation history and limitations](docs/REFERENCE.md#eval-results)

```sh
pnpm typecheck
pnpm test
pnpm build
pnpm smoke:live
pnpm eval -- --mode=deterministic
```

## AI usage log

I used Claude Code for the initial implementation, tests and safety fixes. Antigravity, Gemini, Groq and OpenRouter helped with model comparisons and debugging.

[Implementation and verification log](docs/REFERENCE.md#ai-usage-log) · [Known limitations](docs/REFERENCE.md#known-limits)
