// Non-review pages (plans, tooling) must also be linted before publishing. `cli.ts check-page <file>` lints at
// 402px and 1470px and records a clean page's fingerprint.

import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';

/** Where the stamps are kept (LAYOUT_LINT_STAMPS, for tests, else under the home folder). */
export const stampDir = (): string => process.env.LAYOUT_LINT_STAMPS ?? path.join(homedir(), '.layout-lint', 'stamps');

/**
 * A page's fingerprint: a hash of its bytes. The hook (gate-hook.ts) holds unfingerprinted pages.
 * Bytes are hashed, so files match html sent as text; edits unlint.
 */
export const hashOf = (page: string | Buffer): string => createHash('sha256').update(page).digest('hex').slice(0, 16);

/** Records that the page with this fingerprint was linted, and whether it came out clean. */
export function recordStamp(hash: string, clean: boolean): void {
  mkdirSync(stampDir(), { recursive: true });
  writeFileSync(path.join(stampDir(), `${hash}.json`), JSON.stringify({ clean }));
}

/** What the lint said of the page with this fingerprint: undefined when it was never linted. */
export function stampOf(hash: string): { clean: boolean } | undefined {
  try {
    const s = JSON.parse(readFileSync(path.join(stampDir(), `${hash}.json`), 'utf8')) as { clean?: unknown };
    return { clean: s.clean === true };
  } catch {
    return undefined;
  }
}
