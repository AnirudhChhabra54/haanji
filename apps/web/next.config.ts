import { existsSync } from 'node:fs';
import { join } from 'node:path';
import type { NextConfig } from 'next';

const repoRoot = join(import.meta.dirname, '../..');

// One .env at the repo root serves every package. Variables that are already set win.
const envFile = join(repoRoot, '.env');
if (existsSync(envFile)) process.loadEnvFile(envFile);

const config: NextConfig = {
  // Both load files next to their own code at run time, which bundling breaks.
  serverExternalPackages: ['@electric-sql/pglite', 'pg'],
  outputFileTracingRoot: repoRoot,
  turbopack: { root: repoRoot },
  // The first request to an empty database seeds it from these files.
  outputFileTracingIncludes: { '/**': ['../../data/raw/twiggy_genie_v1/*.json'] },
  // Never ship local secrets, data or logs with a deployment.
  outputFileTracingExcludes: { '/**': ['../../.env*', '../../.pglite-data/**', '../../.claude-*'] },
  poweredByHeader: false,
  headers: async () => [
    {
      source: '/:path*',
      headers: [
        { key: 'X-Content-Type-Options', value: 'nosniff' },
        { key: 'X-Frame-Options', value: 'DENY' },
        // Other sites see only the origin, so the invite code in a group link stays here.
        { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
      ],
    },
  ],
};

export default config;
