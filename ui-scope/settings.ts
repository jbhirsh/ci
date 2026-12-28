// Whether an edit of .github/ci.json, which holds every tool's settings, can change a screen. An
// edit of only the tools below can't. Any other key counts, a new one too.

import { isDeepStrictEqual } from 'node:util';
import { SETTINGS_FILE } from '../lib/app.ts';

/** Tools that take no screenshot and run no browser test. */
function apart() {
  return ['audit', 'autofix', 'gif', 'mutation', 'readme-screenshots', 'review', 'semgrep'];
}

/** The settings that count: all but those of `apart`. Throws on a file that holds no object. */
function counted(text: string): Record<string, unknown> {
  const settings = JSON.parse(text) as Record<string, unknown>;
  return Object.fromEntries(Object.entries(settings).filter(([tool]) => !apart().includes(tool)));
}

/**
 * Whether `file` is the settings file and its edit leaves every screen as it was. A text that can't
 * be had, as of a new file, counts as a change.
 */
export function sameScreens(file: string, before: () => string, after: () => string): boolean {
  if (file !== SETTINGS_FILE) return false;
  try {
    return isDeepStrictEqual(counted(before()), counted(after()));
  } catch {
    return false;
  }
}
