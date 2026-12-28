// The files an import's path can name, for scope.ts and moved.ts.

/** A script, by its extension. */
export const SCRIPT_FILE = /\.[cm]?[jt]sx?$/;

/** The extensions a test's subject may have, in the order they're listed. */
export const SUBJECT_EXTENSIONS = ['.ts', '.tsx', '.mjs'];

/**
 * The files `to`, a path from the repository's root, can name, the likeliest first.
 */
export function named(to: string) {
  if (to.endsWith('.json')) return [to];
  // A `.js` or `.mjs` specifier can name a TypeScript file. Without an extension it can be a folder,
  // so it is never tried bare.
  if (SCRIPT_FILE.test(to)) return [to, ...['.ts', '.tsx'].map((e) => to.replace(/\.m?js$/, e))];
  return [...SUBJECT_EXTENSIONS, '.js', '/index.ts', '/index.tsx'].map((e) => to + e);
}
