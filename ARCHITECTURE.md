# Haanji architecture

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

## Data model

- Users own sessions, MCP tokens, chat history, carts and orders.
- Restaurants supply dishes. Each cart belongs to one restaurant.
- A preview binds a single-use confirmation to the user and the reviewed order. Changing the cart invalidates the preview.

[Full schema and storage choices](docs/ARCHITECTURE.md#database)

## Trade-offs

- Stateless MCP lets requests reach any server instance. External clients must collect user approval because the MCP server cannot see their conversation.
- The web chat checks consent in code. Ambiguous replies can require another turn, which avoids treating an acknowledgement as an order.
- PGlite keeps local setup simple. Vercel needs persistent Postgres because local files do not persist across instances.

See the [detailed design](docs/ARCHITECTURE.md) for concurrency, streaming, group orders and the threat model.
