import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';

/** Look for `relative` in `from` and each folder above it. */
export function findUp(relative: string, from: string = process.cwd()): string | null {
  for (let dir = from; ; dir = dirname(dir)) {
    // Without this comment, Next.js would add the whole repository to the web app's server files.
    const candidate = join(/* turbopackIgnore: true */ dir, relative);
    if (existsSync(candidate)) return candidate;
    if (dirname(dir) === dir) return null;
  }
}
