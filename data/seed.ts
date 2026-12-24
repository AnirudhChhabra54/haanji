/** Idempotent seed: `pnpm seed`. Uses DATABASE_URL when set, otherwise local PGlite. */
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { createDb, seed } from '../packages/commerce/src/index.js';

const envFile = fileURLToPath(new URL('../.env', import.meta.url));
if (existsSync(envFile)) process.loadEnvFile(envFile);

const { db, mode, close } = await createDb();
try {
  const counts = await seed(db);
  console.log(`Seeded ${counts.restaurants} restaurants and ${counts.dishes} dishes (${mode}).`);
} finally {
  await close();
}
