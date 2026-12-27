export class UsageError extends Error {}

/** The tag becomes part of a file name, so it cannot hold dots, slashes or capitals. */
export function requireTag(value: string): string {
  if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(value) || value.length > 40) {
    throw new UsageError('--tag must be lowercase letters, digits and single hyphens, up to 40 characters.');
  }
  return value;
}
