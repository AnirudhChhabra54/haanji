# @haanji/mcp-server

Haanji's food ordering as an MCP server: stateless Streamable HTTP, one bearer token per user,
10 tools. All rules are enforced in `@haanji/commerce` and `@haanji/guard`, not in prompts.

## Run it locally

```sh
pnpm install
pnpm --filter @haanji/mcp-server start:dev
```

This prints the URL (`http://127.0.0.1:8787/mcp`) and a token for a new test user. Tokens keep
working across restarts. Optional variables: `PORT`, `DIET` (`veg`, `eggetarian`, `jain`,
`nonveg`), `ALLERGENS` (comma-separated), `CITY`, `BUDGET`, and `DATABASE_URL` for Postgres.
Without `DATABASE_URL` it uses `.pglite-data`, which only one process can open at a time.

## Connect a client

Replace `<token>` with the printed token.

**Cursor**, in `.cursor/mcp.json` or `~/.cursor/mcp.json`:

```json
{
  "mcpServers": {
    "haanji": {
      "url": "http://127.0.0.1:8787/mcp",
      "headers": { "Authorization": "Bearer <token>" }
    }
  }
}
```

**Claude Desktop**, in `claude_desktop_config.json` (Settings, Developer, Edit Config). It starts
local servers over stdio, so `mcp-remote` bridges to HTTP. Keep `Authorization:${AUTH_HEADER}`
free of spaces. Restart the app afterwards.

```json
{
  "mcpServers": {
    "haanji": {
      "command": "npx",
      "args": [
        "-y",
        "mcp-remote",
        "http://127.0.0.1:8787/mcp",
        "--header",
        "Authorization:${AUTH_HEADER}"
      ],
      "env": { "AUTH_HEADER": "Bearer <token>" }
    }
  }
}
```

**MCP Inspector**: run `npx @modelcontextprotocol/inspector`, choose *Streamable HTTP*, enter the
URL and add the header `Authorization: Bearer <token>`. Or from the command line:

```sh
npx @modelcontextprotocol/inspector --cli http://127.0.0.1:8787/mcp --transport http \
  --method tools/list --header "Authorization: Bearer <token>"
```

## Tools

| Tool | Purpose |
| --- | --- |
| `search_restaurants` | Find restaurants by city, cuisine, dish, price, spice, diet, ETA |
| `get_menu` | Dishes, marked with what this user can have and why not |
| `add_to_cart`, `update_cart_item`, `view_cart`, `clear_cart` | One cart, one restaurant at a time |
| `preview_order` | Check everything and get a `confirmation_id` |
| `place_order` | Order with that `confirmation_id`, and nothing else |
| `track_order`, `cancel_order` | The user's own orders only |

The resource `haanji://profile` has the user's name, diet, allergies, city, budget and address.

Results are JSON, both as text and as `structuredContent`. Success has `ok: true`. A refusal has
`isError: true` and:

```json
{ "ok": false, "error": { "code": "…", "message": "…", "remediation": "…", "details": {} } }
```

### Ordering

1. `preview_order` returns a `confirmation_id`: single use, 10 minutes, void after any change to
   the cart, prices or address.
2. The user agrees, then `place_order` is called with it.
3. Over ₹2,000, `place_order` returns `second_confirmation_required` and a new `confirmation_id`,
   and orders nothing until it is called again with that one.

`exclude_allergens` on `add_to_cart` adds allergies to the profile's for this cart. `max_total` is a hard
limit; omit it to keep the cart's, or send `null` to remove it. The profile budget can be exceeded with
`acknowledge_over_budget: true`. Unknown arguments are refused, so `place_order` cannot be given
an address.

The server cannot see whether a person really agreed: a client that ignores the instructions can
confirm by itself. Keep tool approval on for `place_order`.

## Use it in code

```ts
import { createCommerceService } from '@haanji/commerce';
import { handleMcpHttpRequest } from '@haanji/mcp-server';

const commerce = createCommerceService();
const handler = async (request: Request) => handleMcpHttpRequest(request, await commerce);
export { handler as GET, handler as POST, handler as DELETE, handler as OPTIONS };
```

`createHaanjiMcpServer({ commerce, user })` returns an `McpServer` for any other transport.
