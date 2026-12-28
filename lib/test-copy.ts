// A test's own copy of a directory that several tests start from, such as a git repository. Building
// one takes many git commands, and copying it a few milliseconds.

import { appendFileSync, cpSync, mkdirSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

/**
 * For each git command of a `build` that commits or fetches. Git 2.47 and later then tidy up in the
 * background, which makes and removes a lock file in `.git/objects`. A copy made meanwhile can fail.
 */
export const NO_TIDYING = ['-c', 'maintenance.auto=false'];

/** The same for a bare repository a push lands in, as git doesn't pass it the setting. */
export function stopTidying(bare: string): void {
  appendFileSync(path.join(bare, 'config'), '[receive]\n\tautogc = false\n');
}

const built = new Map<string, string>();

/**
 * Fills the empty directory `into` with what `build` makes, built once for each `key` in a test
 * file. `build` must write no path of the directory it is given, as the copy is elsewhere.
 */
export function copyInto(into: string, key: string, build: (dir: string) => void): void {
  let from = built.get(key);
  if (from === undefined) {
    from = path.join(mkdtempSync(path.join(tmpdir(), 'built-')), 'dir');
    mkdirSync(from);
    build(from);
    built.set(key, from);
  }
  cpSync(from, into, { recursive: true, verbatimSymlinks: true, preserveTimestamps: true });
}
