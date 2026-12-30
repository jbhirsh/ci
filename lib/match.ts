// Which paths a setting picks: any `include` and no `exclude` glob, by
// path.matchesGlob. A wildcard skips dot segments, so name `.github/` paths
// outright.

import path from 'node:path';

/**
 * A list of globs from an app's settings, checked.
 *
 * @param value
 * @param name the setting, for the error
 * @param fallback when the setting is absent
 */
export function globList(value: unknown, name: string, fallback: string[]): string[] {
  if (value === undefined) return fallback;
  if (!Array.isArray(value) || !value.every((g): g is string => typeof g === 'string' && g !== '')) {
    throw new Error(`.github/ci.json: ${name} must be a list of globs`);
  }
  return value;
}

/**
 * Whether `file` matches the glob.
 *
 * @param file a repository path, with forward slashes
 * @param glob
 */
export function matches(file: string, glob: string) {
  return path.posix.matchesGlob(file, glob);
}

/**
 * Whether `file` matches any of the globs.
 *
 * @param file a repository path, with forward slashes
 * @param globs
 */
export function matchesAny(file: string, globs: string[]) {
  return globs.some((glob) => matches(file, glob));
}

/**
 * The files that match `include` and not `exclude`, in order.
 */
export function pick(files: string[], { include, exclude }: { include: string[]; exclude: string[] }): string[] {
  return files.filter((file) => matchesAny(file, include) && !matchesAny(file, exclude));
}
