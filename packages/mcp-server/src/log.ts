import { CommerceError } from '@haanji/commerce';
import { z } from 'zod';

/** Log failures that are not ordinary refusals, without the query parameters Drizzle appends. */
export function logUnexpected(where: string, error: unknown): void {
  if (error instanceof CommerceError || error instanceof z.ZodError) return;
  const cause = error instanceof Error && error.cause instanceof Error ? error.cause : error;
  const text = cause instanceof Error ? `${cause.name}: ${cause.message}` : 'non-error thrown';
  console.error(`[haanji-mcp] ${where} failed: ${text.split('\nparams:')[0]}`);
}
