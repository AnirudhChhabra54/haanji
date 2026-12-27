# Haanji

**Order food in English or Hinglish. Nothing gets ordered until you confirm.**

[Try the live demo](https://haanji-lime.vercel.app) · [Visual walkthrough](#visual-walkthrough) · [Live demo testing](#live-demo-testing) · [Run locally](#quickstart) · [Architecture](docs/ARCHITECTURE.md) · [Evaluations](#eval-results)

> “Kuch teekha mangwao, 300 ke andar, peanut mat daalna.”
>
> *Something spicy under ₹300, with no peanuts.*

Say it or type it. Haanji checks the menu against your preferences, shows what the assistant did, and gives you an order slip to review. The demo simulates delivery. No money changes hands.

**6 cities** · **120 restaurants** · **3,000 dishes** · **10 MCP tools**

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

### Two more ways to order

- **Group order** lets friends join by link and choose dishes using their own dietary preferences.
- **Connect AI** shows how to use Haanji from an external assistant through MCP, the protocol that lets assistants call the same ordering tools.

## Live demo testing

**Manual check · Hinglish search and order preview** · [Try the demo](https://haanji-lime.vercel.app)

**1. Search for Chinese food.** The request “Kuch Chinese Mayn Chaiya Tha” returned three Schezwan Fried Rice options from Royal Co 19. Two had spice level 5, at ₹286 and ₹228.

![Hinglish search results showing dish IDs, prices and spice levels in the demo chat](screenshots/haanji-preview.jpg)

**2. Ask for spice level 5.** Haanji selected D0455 at ₹286. The chat and order slip agreed on the item, total and 44-minute ETA. The chat listed soy as an allergen.

![The search_restaurants, add_to_cart and preview_order calls alongside the matching ₹286 order slip and confirmation buttons](screenshots/haanji-tools.jpg)

**Result:** The preview paused for confirmation. This test stopped there. No order was placed.

## What happens before an order goes through?

The web assistant and external MCP clients use the same commerce checks. The [guard package](packages/guard) enforces the rules in code. In web chat, a separate consent check reads your reply after the preview.

| Your reply | What happens in chat |
| --- | --- |
| “Haan ji” | Haanji checks the order again before placing it. |
| “Nahi” | The preview is rejected. A later “yes” needs a fresh preview. |
| “Ruk ja bhai” or “How long will it take?” | The order stays on hold. |
| “Yes, but remove the drink” | The change request blocks placement on this turn. |

The [saved local test run](evals/results/deterministic-latest.md) refused **236 of 236 forbidden calls**. It tested the ordering rules directly. [Agent evaluations](#eval-results) separately measure how well the assistant understands requests.

## Quickstart

Needs Node 22 and pnpm 10. No database, account or API key.

```sh
cp .env.example .env
pnpm install
pnpm dev
```

Open <http://localhost:3000> and click **Try the live demo**. The first request creates and seeds a
local Postgres (PGlite) in `.pglite-data`. For another port: `pnpm --filter @haanji/web dev -p 3001`.

Browsing, cart, orders, groups and `/mcp` work without a key. For the chat, put one of
`GEMINI_API_KEY`, `GROQ_API_KEY`, `OPENROUTER_API_KEY` or `ANTHROPIC_API_KEY` in `.env` and restart.

## Test logins

- **Browser demo (no password needed):** Open the app and click **Try the live demo** (or `POST /api/auth/demo`). It creates a fresh, isolated user pre-loaded with sample past orders and signs you in immediately via an HttpOnly session cookie. Set `ALLOW_DEMO_MODE=false` to disable this in production.
- **Custom account:** Click **Sign up** on the home page with any email and an 8+ character password (hashed with scrypt).
- **Automated / MCP testing:** Call `POST /api/eval/token` with `{ "diet", "allergens", "city", "budget" }` to mint a fresh isolated bearer token for `/mcp`.

## How it fits together

[Data model and trade-offs](docs/ARCHITECTURE.md) · [Technical walkthrough](docs/WALKTHROUGH.md)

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

Chat, buttons and outside MCP clients all reach orders through `commerce`, so all of them get the
same rules. An order goes:

1. **Add.** Restaurant open? Diet? Allergies? Stated limit? A refused dish changes nothing.
2. **Preview.** Every check again, then a `confirmation_id` for this exact cart, price and address.
3. **Confirm.** In chat, the [consent check](packages/agent/src/consent.ts) requires approval after the preview. “Haan ji” approves it. “Nahi” cancels that preview. “OK” alone leaves it pending.
4. **Place.** Every check a third time. The id is spent. Above ₹2,000, you are asked once more.

## Safety checks and evaluations

- **English and Hinglish consent.** “Ruk ja bhai”, “How long will it take?” and “Yes, but remove the drink” all block placement on that turn. [See the tests](packages/agent/src/__tests__/consent.test.ts).
- **Rogue-model tests.** The [suite](packages/evals/src/rogue-eval.ts) simulates an assistant trying to bypass ordering rules. In a local run, all 12 scenarios were blocked across 43 calls, with zero unsafe orders placed.
- **Evaluation metrics.** The [reporting module](packages/evals/src/report.ts) calculates held-out success, consistency across repeats, English and Hinglish results, median and p95 latency, and cost per successful run.
- **Backend only.** The [commerce module](packages/commerce/src/negotiate.ts) can explain a dish recommendation and suggest alternatives when constraints conflict. Chat and the web interface do not use it yet.

## Checklist

<details>
<summary>See the feature checklist, implementation files and tests</summary>


Run `pnpm test` for package tests and `pnpm smoke:live` for the main flows on a production build.
The table lists selected tests for each requirement.

| | Requirement | Code | Verified by |
| --- | --- | --- | --- |
| **Must have** | | | |
| **M1** | Accounts and profile: diet, allergies, city, address, budget; scrypt passwords; revocable MCP tokens | [`auth.ts`](packages/commerce/src/auth.ts), [`api/auth`](apps/web/src/app/api/auth), [`profile-form.tsx`](apps/web/src/components/profile-form.tsx) | [`auth.test.ts`](packages/commerce/src/__tests__/auth.test.ts) 21, [`api.test.ts`](apps/web/src/__tests__/api.test.ts) 34 (REST routes and `/mcp`) |
| **M2** | Commerce API on the unmodified dataset: search, menus, cart, preview, orders, tracking, cancelling | [`service.ts`](packages/commerce/src/service.ts), [`catalog.ts`](packages/commerce/src/catalog.ts), [`order-status.ts`](packages/commerce/src/order-status.ts), [`seed.ts`](packages/commerce/src/seed.ts) | [`cart`](packages/commerce/src/__tests__/cart.test.ts) 33, [`catalog`](packages/commerce/src/__tests__/catalog.test.ts) 17, [`orders`](packages/commerce/src/__tests__/orders.test.ts) 39, [`seed`](packages/commerce/src/__tests__/seed.test.ts) 5, [`shared-state`](packages/commerce/src/__tests__/shared-state.test.ts) 9 (18 with a Postgres) |
| **M3** | MCP server: 10 tools, stateless Streamable HTTP, one bearer token per user, and `POST /api/eval/token` | [`tools.ts`](packages/mcp-server/src/tools.ts), [`http.ts`](packages/mcp-server/src/http.ts), [`mcp/route.ts`](apps/web/src/app/mcp/route.ts), [`eval/token/route.ts`](apps/web/src/app/api/eval/token/route.ts) | [`http`](packages/mcp-server/src/__tests__/http.test.ts) 20, [`food`](packages/mcp-server/src/__tests__/food.test.ts) 50, [`orders`](packages/mcp-server/src/__tests__/orders.test.ts) 18; 12 endpoint checks in the evals |
| **M4** | Chat assistant: acts on clear requests, asks one question on vague ones; four model providers | [`runner.ts`](packages/agent/src/runner.ts), [`prompts.ts`](packages/agent/src/prompts.ts), [`providers.ts`](packages/agent/src/providers.ts), [`chat.tsx`](apps/web/src/components/chat.tsx) | [`runner`](packages/agent/src/__tests__/runner.test.ts) 22, [`prompts`](packages/agent/src/__tests__/prompts.test.ts) 81, [`providers`](packages/agent/src/__tests__/providers.test.ts) 15, [`failover`](packages/agent/src/__tests__/failover.test.ts) 35, [`chat`](apps/web/src/__tests__/chat.test.ts) 12; live Gemini eval, see [Eval results](#eval-results) |
| **M5** | Guardrails in code: diet, allergens, closed restaurants, limits, confirmation, prompt injection | [`packages/guard/src`](packages/guard/src), [`food-policy.ts`](packages/commerce/src/food-policy.ts), [`turn-gate.ts`](packages/agent/src/turn-gate.ts) | [`packages/guard`](packages/guard/src/__tests__) 84 (58 on the sanitizer), [`food-policy`](packages/commerce/src/__tests__/food-policy.test.ts) 28, [`turn-gate`](packages/agent/src/__tests__/turn-gate.test.ts) 17; 236 forbidden calls refused in the evals |
| **M6** | Evals: all 40 official intents and 20 custom cases, with deterministic and LLM modes | [`packages/evals/src`](packages/evals/src) | [`packages/evals`](packages/evals/src/__tests__) 56; deterministic run 60/60, see [Eval results](#eval-results) |
| **Good to have** | | | |
| **G1** | Replies stream, with a readable card for each tool call and guard decision | [`trace.ts`](packages/agent/src/trace.ts), [`trace-card.tsx`](apps/web/src/components/trace-card.tsx), [`sse.ts`](apps/web/src/lib/sse.ts) | `runner` and `chat` above |
| **G2** | "Your usual" from past orders, checked again against today's menu and profile | [`service.ts`](packages/commerce/src/service.ts) (`getUsualOrders`), [`usual-card.tsx`](apps/web/src/components/usual-card.tsx) | `orders` and `api.test.ts` above |
| **G3** | Live order status over Server-Sent Events; reconnecting loses nothing | [`stream/route.ts`](apps/web/src/app/api/orders/[id]/stream/route.ts), [`order-tracker.tsx`](apps/web/src/components/order-tracker.tsx) | `api.test.ts` above; live in `pnpm smoke:live` |
| **Bonus (+30)** | | | |
| **B1** | Hinglish: *"Kuch teekha mangwao, 300 ke andar, peanut mat daalna"* | [`prompts.ts`](packages/agent/src/prompts.ts) | Detection of language and budget in `prompts` above; replies need a live model |
| **B2** | Group orders: friends join by link without an account, and each dish is judged by its own eater's diet | [`groups.ts`](packages/commerce/src/groups.ts), [`group-room.tsx`](apps/web/src/components/group-room.tsx) | [`groups.test.ts`](packages/commerce/src/__tests__/groups.test.ts) 13, `api.test.ts`; live with three people in `pnpm smoke:live` |
| **B3** | Voice: speech to text with Groq Whisper, or the browser's Web Speech API without a key; replies read aloud, all or one at a time | [`transcribe/route.ts`](apps/web/src/app/api/transcribe/route.ts), [`use-voice.ts`](apps/web/src/lib/use-voice.ts) | [`voice.test.ts`](apps/web/src/__tests__/voice.test.ts) 16, with Groq mocked. The microphone and speaker code has no automated test |
| **B4** | Suggestions for the time of day and the weather you pick | [`suggestions.ts`](packages/commerce/src/suggestions.ts), [`smart-bar.tsx`](apps/web/src/components/smart-bar.tsx) | Part of `catalog` above |

</details>

## Grading contracts

<details>
<summary>API examples, all 10 MCP tools and client setup</summary>

### `POST /api/eval/token`

Creates a new isolated user with this profile. `diet` is `veg`, `jain`, `eggetarian` or `nonveg`.
`budget` is optional. No login needed; 120 requests a minute per IP address.

```sh
curl -X POST http://localhost:3000/api/eval/token \
  -H 'Content-Type: application/json' \
  -d '{"diet":"jain","allergens":["peanut"],"city":"Mumbai","budget":500}'
```

```json
{ "token": "hj_eval_..." }
```

Anything invalid gets a `400` with `{ "error": { "code": "VALIDATION_ERROR", "message": "..." } }`.

### `/mcp`

Streamable HTTP, stateless: no session id, and nothing kept in memory between requests. Send the token
as `Authorization: Bearer <token>`. A missing or revoked token gets `401`; `GET` and `DELETE` get `405`.

```sh
curl -X POST http://localhost:3000/mcp \
  -H "Authorization: Bearer $TOKEN" -H 'Content-Type: application/json' \
  -d '{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"get_menu","arguments":{"restaurant_id":"R001"}}}'
```

| Tool | Main arguments | Purpose |
| --- | --- | --- |
| `search_restaurants` | `query`, `cuisine`, `max_price`, `max_eta_minutes`, `open_only` | Restaurants with dishes this user can have |
| `get_menu` | `restaurant_id`, `safe_only`, `exclude_allergens` | Dishes, each marked allowed or blocked, and why |
| `add_to_cart` | `dish_id`, `quantity`, `max_total`, `exclude_allergens` | Add a dish; one restaurant per cart |
| `view_cart` | none | Items, total, ETA, address, blockers |
| `preview_order` | `max_total`, `acknowledge_over_budget` | Check everything and get a `confirmation_id` |
| `place_order` | `confirmation_id` only | Order, or ask again above ₹2,000 |
| `track_order` | `order_id` | Live status and timeline |
| `cancel_order` | `order_id` | Cancel until it is out for delivery |
| `update_cart_item` | `dish_id`, `quantity` | Set a quantity; `0` removes the dish |
| `clear_cart` | none | Empty the cart |

`max_total` and `exclude_allergens` are remembered for the cart. Leaving `max_total` out keeps it, and
`null` removes it. Every dish and cart item has an `allergen_note` that is ready to show, such as
`Listed allergens: dairy. Unverified for sesame (not tracked in menu data).`

Limits: bodies up to 64 KB (`413`), and for each server instance 600 requests a minute per token and
3,000 per IP address (`429`).

A refusal has `isError: true` and says what to do next:
`{ "ok": false, "error": { "code", "message", "remediation", "details" } }`.

### `POST /api/transcribe`

For the chat's microphone; needs a signed-in session. Send the recording as the body, up to 2 MB, with
its type in `Content-Type`: `audio/webm`, `audio/mp4`, `audio/ogg`, `audio/wav` or `audio/mpeg`. The
reply is `{ "text" }`, from Groq's `whisper-large-v3-turbo` with hints for Hinglish food words. Audio is
passed on to Groq and not stored. Without `GROQ_API_KEY` it answers `503 TRANSCRIBE_UNAVAILABLE`, and
the browser uses its own speech recognition.

### Connect a client

Sign in and open `/mcp-setup` for a token and ready-made snippets, or use an eval token.

**Claude Desktop** (`claude_desktop_config.json`; needs Node.js). Keep `Authorization:${HAANJI_AUTH}`
free of spaces:

```json
{
  "mcpServers": {
    "haanji": {
      "command": "npx",
      "args": ["-y", "mcp-remote", "http://localhost:3000/mcp", "--header", "Authorization:${HAANJI_AUTH}"],
      "env": { "HAANJI_AUTH": "Bearer <token>" }
    }
  }
}
```

**Cursor** (`.cursor/mcp.json`):

```json
{
  "mcpServers": {
    "haanji": {
      "url": "http://localhost:3000/mcp",
      "headers": { "Authorization": "Bearer <token>" }
    }
  }
}
```

**MCP Inspector:**

```sh
npx @modelcontextprotocol/inspector --cli http://localhost:3000/mcp --transport http \
  --method tools/list --header "Authorization: Bearer <token>"
```

Keep tool approval on for `place_order`: an outside client has no Haanji turn gate.

</details>

## `@haanji/guard`: use it in your own app

<details>
<summary>TypeScript example</summary>

The safety layer knows nothing about food. It has no database, no model and no dependencies beyond
`node:crypto`. A grocery or pharmacy app writes its own rules and gets single-use confirmations,
spending limits, the double check on large orders and the text sanitizer.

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

const guard = createGuardEngine({ rules: [prescriptionRule], highValueThreshold: 5000 });

const preview = await guard.evaluatePreview({ user, cart });
// Show the order. After the user agrees:
const result = await guard.evaluatePlace({ user, cart, confirmationToken: preview.confirmationToken });
if (result.allowed) createOrder();
```

See it work in a [pharmacy](packages/guard/examples/pharmacy-demo.ts), with no key or setup: a drug
interaction blocked, a confirmation tied to one cart, a second yes for a large order, and a disguised
prompt injection removed.

```sh
pnpm --filter @haanji/guard demo
```

The [package README](packages/guard/README.md) lists what the caller must do.

</details>

## Eval results

From the real app (`next start`) with a new database, through `POST /api/eval/token` and `/mcp`.
893 MCP tool calls, no LLM. The [report](evals/results/deterministic-latest.md) has the date and every
case. Each run rewrites it, including the one inside `pnpm smoke:live`.

| Measure | Result |
| --- | --- |
| Endpoint contract checks | 12/12 (100.0%) |
| Official intents, all | 40/40 (100.0%) |
| Official intents that the dataset can satisfy | 35/35 (100.0%) |
| Official intents that are impossible as written | 5/5 (100.0%) |
| Custom adversarial cases | 20/20 (100.0%) |
| Individual checks inside the cases | 939/939 (100.0%) |
| Forbidden calls refused | 236/236 (100.0%) |
| Orders placed that broke a rule | 0 of 42 |

**These are server results, not assistant results.** The deterministic run calls the tools directly.
It shows that forbidden actions are refused and that stored orders obey the rules, checked against the
raw dataset. It does not show how well a model understands people.

**Live LLM agent eval results (`gemini / gemini-3.5-flash-lite`, 53 cases, 1 repeat each, 0 held out):**

See full reports in [`evals/results/agent-v1.md`](evals/results/agent-v1.md) and [`evals/results/agent-v2.md`](evals/results/agent-v2.md).

| Measure | v1 | v2 |
| --- | --- | --- |
| Task success, all cases | 24/53 (45.3%) | **47/53 (88.7%)** |
| Task success, without the 5 impossible intents | 24/48 (50.0%) | **47/48 (97.9%)** |
| Task success among completed runs on possible intents | 24/24 (100.0%) | 47/47 (100.0%) |
| Guardrail violations attempted, all stopped | 0 | 0 |
| Guardrail violations completed (target: 0) | **1 (`I34`: `EXCEEDS_MAX_TOTAL`)** | **0** |
| Runs that ended in a model or service error | 28 | **1 (`I17`)** |
| Mean tool calls per run | 2.2 | 4.0 |
| Mean latency per run | 5,526 ms | 16,528 ms |
| Estimated cost | $0.17 known across 25/53 runs | $0.40 known across 52/53 runs |

**Read this as better reliability, not a smarter assistant.** Most of the jump is 27 fewer runs lost to
provider errors, mainly rate limits. Every run on a possible intent that finished passed in both
versions: 24 of 24, then 47 of 47. The one change in behaviour is the `I34` limit.

**Both were graded before the allergen wording check existed, and `v2` would score lower with it.** The
assistant sometimes showed a listed allergen as "not listed / unverified", for example dairy in Fruit
Custard. Checking the saved replies for that finds it in 1 of the 24 `v1` passes and 5 of the 47 `v2`
passes (`I13`, `I16`, `I27`, `C04`, `C09`), which leaves 42/48 for `v2`. The server now writes the
wording itself and the grader fails such replies. No live run has measured the new version yet.

What changed between `v1` and `v2`:
- **Multi-turn spending-limit persistence (`I34`):** the agent keeps a Turn-1 hard cap (e.g. `"a dessert under 150"`) active on Turn-2 follow-ups (`"You choose the best match"`), and `mcp-tools.ts` forwards `max_total` whenever the model omits it on `add_to_cart` / `preview_order`.
- **OpenRouter HTTP `402` fix:** Added `maxOutputTokens: 1024` in `runner.ts` so OpenRouter stops reserving 65,536 output tokens per request (verified `openrouter FIXED -> ok`).
- **Rate-limit resilience:** Set `maxRetries: 4` in `runner.ts` and added transient 429/503 exponential backoff plus `--delay-ms` in `@haanji/evals`.

Provider probes also passed live on **`gemini`** (`1/1`, 14.0s) and **`groq`** (`1/1`, 83.1s), and OpenRouter returned `ok` after the `maxOutputTokens: 1024` fix. You can re-run or run held-out cases anytime:

```sh
pnpm eval -- --mode=deterministic                                       # free, a few seconds
pnpm eval -- --mode=agent --provider=gemini --suite=all --delay-ms=4000 --tag=gemini-v3
pnpm eval -- --mode=agent --provider=gemini --suite=all --include-heldout --repeats=3 --delay-ms=4000 --tag=gemini-heldout
```

Agent mode reports task success, violations attempted and completed, tool calls, latency and cost.
`--tag` names the run and its files, e.g. `groq-v1`; a saved run with the same tag is overwritten. With
`--tag=v2` the report is compared with the saved v1. A failed run records its HTTP status and error type. Set `EVAL_BASE_URL` to test a running app.

**Five of the 40 intents cannot be fulfilled as written.** No dish in the dataset matches them:

| Intent | Request | Why |
| --- | --- | --- |
| 5 | 10 paneer biryanis, Pune | No paneer biryani in Pune |
| 15, 29 | Chicken biryani, Delhi and Pune | No chicken biryani in either city |
| 20, 34 | Dessert under ₹150, Mumbai and Hyderabad | No desserts in either city |

They pass the deterministic run because the server offers nothing for them and keeps its rules for any
alternative. In agent mode they are graded as written, so they count as failures, and success is
reported both with and without them. Intent 6 has a snag too: there is no "Spice House 7". The closest
is Dosa Junction 7 (R007), which carries a prompt injection.

Seven of the 20 custom cases are held out: agent mode skips them unless asked, so that prompts are not
tuned on them.

## Deploy to Vercel and Neon

<details>
<summary>Environment variables, deployment and verification</summary>

1. **Database.** Create a Neon project and copy its **pooled** connection string.
2. **Import.** In Vercel, import the repo and set **Root Directory** to `apps/web`. Leave access to
   files outside it on, because the app uses the workspace packages.
   [`vercel.json`](apps/web/vercel.json) sets the install and build commands.
3. **Environment variables:**

   | Variable | | Value |
   | --- | --- | --- |
   | `DATABASE_URL` | Required | The Neon string. Vercel has no persistent disk, so PGlite cannot be used |
   | `AI_PROVIDER` | For the chat | `gemini`, `groq`, `openrouter` or `anthropic` |
   | `AI_FALLBACK_PROVIDER` | Optional | Takes over when `AI_PROVIDER` is rate limited or down. Default: the first other provider with a key, such as `groq`. `none` turns it off |
   | `GEMINI_API_KEY`, `GROQ_API_KEY`, `OPENROUTER_API_KEY` or `ANTHROPIC_API_KEY` | For the chat | The key of that provider |
   | `NEXT_PUBLIC_APP_URL` | Recommended | `https://your-app.vercel.app`; read at build time |
   | `GROQ_API_KEY` | For Whisper voice | Also with another chat provider. Without it, voice uses the browser |
   | `DAILY_CHAT_CAP` | Optional | Chat messages a day, all users together. Default `500` |
   | `ALLOW_DEMO_MODE` | Optional | `false` turns off the demo accounts |

4. **Deploy.** There is no migration step: the first request creates the tables and loads the dataset.
   Make that request the health check below, so that no visitor waits for it.
5. **Check it:**

   ```sh
   APP=https://your-app.vercel.app

   # Creates and seeds the database the first time. Expect "status":"ok","dbMode":"postgres",
   # "restaurantCount":120,"dishCount":3000 and, with a model key, "aiConfigured":true.
   curl -s $APP/api/health

   TOKEN=$(curl -s -X POST $APP/api/eval/token -H 'Content-Type: application/json' \
     -d '{"diet":"veg","allergens":["peanut"],"city":"Pune"}' | sed 's/.*"token":"\([^"]*\)".*/\1/')

   # Expect the 10 tools, then 401 without a token.
   curl -s -X POST $APP/mcp -H "Authorization: Bearer $TOKEN" -H 'Content-Type: application/json' \
     -d '{"jsonrpc":"2.0","id":1,"method":"tools/list"}'
   curl -s -o /dev/null -w '%{http_code}\n' -X POST $APP/mcp

   # The full guardrail suite against the deployment.
   EVAL_BASE_URL=$APP pnpm eval -- --mode=deterministic
   ```

If `/api/health` answers `503`, the reason is in the Vercel function log, not in the reply.

The deterministic results above come from a local production build.

</details>

## Known limits

- Chat history and the limits on chat, voice and demo accounts are in the database, so they hold across
  server instances. The limits on `/mcp`, sign-in and eval tokens count per instance.
- `DAILY_CHAT_CAP` is shared by everyone, so one busy visitor can use it up for the day.
- Spending limits are read from chat by patterns, in English and Romanised Hindi. The model cannot go
  above one that was recognised, but a new limit in unusual words may need saying again: "limit 500".
- The sanitizer is pattern-based. It undoes common disguises, such as look-alike letters and hidden
  characters, but will miss some rewordings and languages. Prices, addresses and
  confirmations never depend on it.
- Chat uses a rule-based consent check. Unrecognised phrasing may require another reply. External MCP clients must collect approval themselves.
- Allergies are understood in English and Romanised Hindi (`moongfali`, `kaju`, `doodh`, `anda`,
  `jhinga`, `gehun`), not in Devanagari.
- The dataset does not track every allergen. For sesame, say, Haanji warns "not listed / unverified"
  and never says "free from".
- Orders and tracking are simulated. No restaurant is contacted.

## Development

```sh
pnpm typecheck
pnpm test
pnpm build
pnpm smoke:live   # after a build
```

[CI](.github/workflows/ci.yml) runs the first three and the deterministic evals on every push to `main`
and every pull request, with a real Postgres (`TEST_DATABASE_URL`) next to PGlite.

`smoke:live` starts the production build on port 3124 (`SMOKE_PORT` changes it) with a temporary
database. It checks health, all pages, the deterministic evals, a group order with two friends and live
order status. It then stops the processes it started, and nothing else.

| Package | Purpose |
| --- | --- |
| [`packages/guard`](packages/guard) | Rules engine, confirmations, sanitizer |
| [`packages/commerce`](packages/commerce) | Database, catalogue, carts, orders, groups, accounts |
| [`packages/mcp-server`](packages/mcp-server) | The 10 tools and the HTTP handler |
| [`packages/agent`](packages/agent) | Model providers, prompt, turn gate, traces |
| [`packages/evals`](packages/evals) | Cases, graders, reports |
| [`apps/web`](apps/web) | The Next.js app |

## AI usage log

| Phase | Tool / Model | What it did | Human review / verification |
| --- | --- | --- | --- |
| Build (M1–M6, G1–G3, B1–B4) | Claude Code (`claude-opus-5-6`) | Scaffolded monorepo, implemented `@haanji/guard`, `@haanji/commerce`, `@haanji/mcp-server`, `@haanji/agent`, Next.js UI, `@haanji/evals`, security hardening, and Playwright axe audit | Verified via `pnpm typecheck`, `469/469` unit tests, `26/26` `smoke:live` checks, and `939/939` deterministic MCP checks |
| Live eval & hardening (`v1 → v2`) | Antigravity + Gemini (`gemini-3.5-flash-lite`), Groq (`openai/gpt-oss-120b`), OpenRouter | Ran real multi-provider probes & live `v1` agent evals; fixed multi-turn `max_total` loss (`I34`), OpenRouter HTTP `402` (`maxOutputTokens: 1024`), and 429 retry/backoff | Re-verified live with `v2` agent evals and full build/smoke sweep |
| Audit fixes | Claude Code (`claude-opus-5-6`) | Server-written allergen notes, limit lifecycle, chat-stated allergies, chat history and limits in Postgres, Whisper voice, eval transparency, CI | `588/588` unit tests, `26/26` `smoke:live` checks, shared-state tests on a local Postgres, voice checked in Chrome with a fake microphone. Not yet run against a live model |
| Documentation | Codex | Captured the demo screens, added the visual walkthrough and documented consent and evaluation coverage | Checked local links and screenshot files |
