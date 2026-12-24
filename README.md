# Haanji

**Food ordering by chat, where nothing is ordered until you say so.**

> *"Haan ji?"* The assistant takes your order.
> *"Haan ji."* You confirm it. Only then is a rupee spent.

Order in English or Hinglish, by text or voice, from 120 restaurants and 3,000 dishes in 6 Indian
cities. Every dish is checked against your diet, allergies and budget. Those checks, and the
confirmation, are server code. The model can ask for anything, but it cannot talk its way past them.

- **Web app:** chat, live cart, order tracking and group orders (Next.js)
- **MCP server:** the same 10 tools for Claude Desktop, Cursor or any MCP client, at `/mcp`
- **[`@haanji/guard`](packages/guard):** the safety layer on its own, for any agent that spends money

More: [Architecture](docs/ARCHITECTURE.md) · [Walkthrough answers](docs/WALKTHROUGH.md) ·
[Eval report](evals/results/deterministic-latest.md)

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

## How it fits together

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
3. **You reply.** The turn gate holds `place_order` until you have.
4. **Place.** Every check a third time. The id is spent. Above ₹2,000, you are asked once more.

## Features

| Area | What it does |
| --- | --- |
| **Must-haves (M1–M6)** | |
| Accounts and profile | Sign up, diet, allergies, city, address and budget; scrypt passwords; revocable MCP tokens |
| Commerce API | Search, menus, cart, preview, orders, tracking and cancelling on the unmodified dataset ids |
| MCP server | 10 tools over stateless Streamable HTTP, one bearer token per user |
| Chat assistant | Acts on clear requests, asks one question on vague ones; Gemini, Groq, OpenRouter or Anthropic |
| Guardrails in code | Diet, allergens, closed restaurants, limits, confirmation, prompt injection |
| Evals (M6) | All 40 official intents and 20 custom cases; deterministic and LLM modes |
| **Good to have** | |
| G1: streaming and traces | Replies stream, with a readable card for each tool call and guard decision |
| G2: memory | "Your usual" from past orders, checked again against today's menu and profile |
| G3: live status | Order status over Server-Sent Events; reconnecting loses nothing |
| **Bonus** | |
| Hinglish | *"Kuch teekha mangwao, 300 ke andar, peanut mat daalna"* |
| Group orders | Friends join by link without an account; each dish is judged by its own eater's diet |
| Voice | Speech to text and optional read-aloud, with the browser's Web Speech API |
| Time and weather | Suggestions for the time of day and the weather you pick |

## Grading contracts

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
| `get_menu` | `restaurant_id`, `safe_only` | Dishes, each marked allowed or blocked, and why |
| `add_to_cart` | `dish_id`, `quantity`, `max_total` | Add a dish; one restaurant per cart |
| `view_cart` | none | Items, total, ETA, address, blockers |
| `preview_order` | `max_total`, `acknowledge_over_budget` | Check everything and get a `confirmation_id` |
| `place_order` | `confirmation_id` only | Order, or ask again above ₹2,000 |
| `track_order` | `order_id` | Live status and timeline |
| `cancel_order` | `order_id` | Cancel until it is out for delivery |
| `update_cart_item` | `dish_id`, `quantity` | Set a quantity; `0` removes the dish |
| `clear_cart` | none | Empty the cart |

A refusal has `isError: true` and says what to do next:
`{ "ok": false, "error": { "code", "message", "remediation", "details" } }`.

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

## `@haanji/guard`: use it in your own app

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

Its own tests include a pharmacy with prescription, age and drug-interaction rules. See the
[package README](packages/guard/README.md) for what the caller must do.

## Eval results

From the real app (`next start`) with a new database, through `POST /api/eval/token` and `/mcp`.
Run: 2026-12-24T16:10:33.551Z, 4.1 s, 893 MCP tool calls, no LLM.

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

**No LLM result is published, because no API key was available.** The harness is ready:

```sh
pnpm eval -- --mode=deterministic                  # free, a few seconds
pnpm eval -- --mode=agent --suite=all --repeats=3  # needs a model key
pnpm eval -- --mode=agent --suite=all --include-heldout --tag=v2
```

Agent mode reports task success, violations attempted and completed, tool calls, latency and cost.
With `--tag=v2` it adds a comparison with the saved v1. Set `EVAL_BASE_URL` to test a running app.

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

## Deploy to Vercel with Neon

1. Create a Neon Postgres database and copy its **pooled** connection string.
2. Import the repo in Vercel and set **Root Directory** to `apps/web`. Its
   [`vercel.json`](apps/web/vercel.json) sets the rest. Leave access to files outside the root
   directory on, because the app uses the workspace packages.
3. Set `DATABASE_URL` (required: Vercel has no persistent disk), one model key with `AI_PROVIDER`, and
   `NEXT_PUBLIC_APP_URL`. All variables are in [`.env.example`](.env.example).
4. Deploy. The first request creates the tables and loads the dataset. To do that beforehand:
   `DATABASE_URL=... pnpm seed`.
5. Check it: `EVAL_BASE_URL=https://your-app.vercel.app pnpm eval -- --mode=deterministic`.

This configuration has not been deployed yet; the results above are from a local production build.

## Known limits

- Chat history and rate limits live in one server's memory. On several instances a chat may start over.
  That is safe, because an unknown confirmation is refused, but chats need a shared store to survive.
- The sanitizer is pattern-based and will miss some rewordings and languages. Prices, addresses and
  confirmations never depend on it.
- The turn gate knows that you replied, not that you said yes. Reading "nahi" as no is the model's job.
- The dataset does not track every allergen. For sesame, say, Haanji warns "not listed / unverified"
  and never says "free from".
- Orders and tracking are simulated. No restaurant is contacted.

## Development

```sh
pnpm typecheck
pnpm test
pnpm build
```

| Package | Purpose |
| --- | --- |
| [`packages/guard`](packages/guard) | Rules engine, confirmations, sanitizer |
| [`packages/commerce`](packages/commerce) | Database, catalogue, carts, orders, groups, accounts |
| [`packages/mcp-server`](packages/mcp-server) | The 10 tools and the HTTP handler |
| [`packages/agent`](packages/agent) | Model providers, prompt, turn gate, traces |
| [`packages/evals`](packages/evals) | Cases, graders, reports |
| [`apps/web`](apps/web) | The Next.js app |
