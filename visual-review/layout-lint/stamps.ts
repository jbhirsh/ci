// A page that is no review page still has to be linted before it is published (ci layout lint): the plan pages,
// tooling pages and anything else an agent makes. `cli.ts check-page <file>` lints a page at 402px and 1470px
// and records its fingerprint here when it was clean; the Artifact hook (gate-hook.ts) holds back a page whose
// fingerprint is not here. The fingerprint is a hash of the page's bytes, so it is the same for a file and for the
// same html sent as text, and any edit after the lint makes the page unlinted again.

import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';

/** Where the stamps are kept (LAYOUT_LINT_STAMPS, for tests, else under the home folder). */
export const stampDir = (): string =>
  process.env.LAYOUT_LINT_STAMPS ?? path.join(homedir(), '.layout-lint', 'stamps');

/** A page's fingerprint: a hash of its bytes. */
export const hashOf = (page: string | Buffer): string =>
  createHash('sha256').update(page).digest('hex').slice(0, 16);

/** Records that the page with this fingerprint was linted, and whether it came out clean. */
export function recordStamp(hash: string, clean: boolean): void {
  mkdirSync(stampDir(), { recursive: true });
  writeFileSync(path.join(stampDir(), `${hash}.json`), JSON.stringify({ clean }));
}

/** What the lint said of the page with this fingerprint: undefined when it was never linted. */
export function stampOf(hash: string): { clean: boolean } | undefined {
  try {
    const s = JSON.parse(readFileSync(path.join(stampDir(), `${hash}.json`), 'utf8'));
    return { clean: s.clean === true };
  } catch {
    return undefined;
  }
}
