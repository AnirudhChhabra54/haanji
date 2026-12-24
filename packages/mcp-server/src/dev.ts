/** Local MCP server on the on-disk database. Run: pnpm --filter @haanji/mcp-server start:dev */
import { createCommerceService, type Diet } from '@haanji/commerce';
import { createNodeMcpServer } from './node-http.js';

const { PORT = '8787', DIET = 'veg', ALLERGENS = '', CITY = 'Bengaluru', BUDGET } = process.env;

const commerce = await createCommerceService();
const { token } = await commerce.auth.createEvalUserAndToken({
  diet: DIET as Diet,
  allergens: ALLERGENS.split(',').filter(Boolean),
  city: CITY,
  budget: BUDGET ? Number(BUDGET) : null,
});

const server = createNodeMcpServer(commerce).listen(Number(PORT), '127.0.0.1', () => {
  console.log(`Haanji MCP server: http://127.0.0.1:${PORT}/mcp`);
  console.log(`Token for a new ${DIET} test user in ${CITY}: ${token}`);
});

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.once(signal, () => {
    server.close();
    server.closeAllConnections();
    void commerce.close().then(() => process.exit(0));
  });
}
