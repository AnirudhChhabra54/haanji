import { mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { PgDatabase, PgQueryResultHKT } from 'drizzle-orm/pg-core';
import { findUp } from '../paths.js';
import * as schema from './schema.js';

/** Any Drizzle Postgres database, or a transaction on one. */
export type Db = PgDatabase<PgQueryResultHKT, typeof schema>;

export interface DbOptions {
  /** Omit to use `DATABASE_URL` when set and on-disk PGlite otherwise. */
  mode?: 'postgres' | 'pglite' | 'memory';
  /** Defaults to `DATABASE_URL`. */
  url?: string;
  /** On-disk PGlite folder. Defaults to `PGLITE_DATA_DIR`, then `.pglite-data` in the repo root. */
  dataDir?: string;
}

export interface DbHandle {
  db: Db;
  mode: 'postgres' | 'pglite' | 'memory';
  close(): Promise<void>;
}

function defaultDataDir(): string {
  if (process.env.PGLITE_DATA_DIR) return process.env.PGLITE_DATA_DIR;
  // Scripts run from different package folders must share one database.
  const marker = findUp('pnpm-workspace.yaml');
  return join(marker ? dirname(marker) : process.cwd(), '.pglite-data');
}

/** Open a database. On-disk PGlite supports one process at a time. */
export async function createDb(options: DbOptions = {}): Promise<DbHandle> {
  const url = options.url ?? process.env.DATABASE_URL;
  const mode = options.mode ?? (url ? 'postgres' : 'pglite');

  if (mode === 'postgres') {
    if (!url) throw new Error('DATABASE_URL is required for postgres mode.');
    const [{ default: pg }, { drizzle }] = await Promise.all([
      import('pg'),
      import('drizzle-orm/node-postgres'),
    ]);
    const pool = new pg.Pool({
      connectionString: url,
      // Long enough for Neon to wake up; without it, an unreachable database hangs the request.
      connectionTimeoutMillis: 10_000,
      // A suspended serverless instance cannot close its connections, so do not keep idle ones.
      idleTimeoutMillis: 5_000,
    });
    // An idle connection dropped by the server must not crash the process.
    pool.on('error', (error) => console.error('Postgres pool error:', error.message));
    return { db: drizzle(pool, { schema }), mode, close: () => pool.end() };
  }

  const [{ PGlite }, { drizzle }] = await Promise.all([
    import('@electric-sql/pglite'),
    import('drizzle-orm/pglite'),
  ]);
  let client;
  if (mode === 'memory') {
    client = new PGlite();
  } else {
    const dataDir = options.dataDir ?? defaultDataDir();
    mkdirSync(dataDir, { recursive: true });
    client = new PGlite(dataDir);
  }
  await client.waitReady;
  return { db: drizzle(client, { schema }), mode, close: () => client.close() };
}
