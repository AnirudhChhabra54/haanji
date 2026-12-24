import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';

/** Look for `relative` in `from` and each folder above it. */
export function findUp(relative: string, from: string = process.cwd()): string | null {
  for (let dir = from; ; dir = dirname(dir)) {
    const candidate = join(dir, relative);
    if (existsSync(candidate)) return candidate;
    if (dirname(dir) === dir) return null;
  }
}
