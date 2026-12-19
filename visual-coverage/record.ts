// The visual run's side of the coverage check (ci#317, step 2): after each
// test, one line says which page and pop-ups the shots it took are of.
// Synced into each app beside the crawl. An app wires it in one fixture, in
// the file where its `test` is made (the same place axe's hook goes):
//
//   _coverage: [
//     async ({ page }, use, info) => {
//       const start = Date.now();
//       await use();
//       await recordCoverage(page, info, start);
//     },
//     { auto: true },
//   ],
//
// What it writes, to `visual-shots/coverage/shots-<worker>.jsonl`, one line a
// test that took a shot: the test's title, the page's path (concrete: the
// crawl's patterns fold it later), the pop-ups open when the test ended, and
// the pictures the test wrote (every PNG under `visual-shots/` newer than the
// test's start). A test with `annotation: { type: 'generated' }` is a
// generated shot (coverage.spec.ts); any other is handwritten, and says why
// with `annotation: { type: 'why', description: 'error' | 'empty' | 'loading'
// | 'filled' }`.
//
// The file is written by the PR's own code, so nothing reads it as proof:
// compare.ts checks its shape, that each picture exists, and takes the
// pictures' hashes from the pictures themselves.

import { appendFileSync, existsSync, mkdirSync, readdirSync, statSync } from 'node:fs';
import path from 'node:path';
import { openNow } from './crawl.ts';
import type { Page } from './crawl.ts';

export const SHOTS = 'visual-shots';
export const SIDE = path.join(SHOTS, 'coverage');

export interface TestInfoLike {
  title: string;
  parallelIndex: number;
  project: { name: string };
  annotations: { type: string; description?: string }[];
}

/** Every PNG under `dir` modified at or after `since`, as a path from `base` (the checkout, as a collected folder keeps it). */
export function pngsSince(base: string, dir: string, since: number): string[] {
  const out: string[] = [];
  if (!existsSync(path.join(base, dir))) return out;
  for (const entry of readdirSync(path.join(base, dir), { withFileTypes: true })) {
    const rel = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (rel !== SIDE) out.push(...pngsSince(base, rel, since));
    } else if (entry.name.endsWith('.png') && statSync(path.join(base, rel)).mtimeMs >= since) {
      out.push(rel);
    }
  }
  return out;
}

/** What Playwright puts after a shot's name in its file: the project and the platform. */
export const suffixOf = (project: { name: string }) => `-${project.name}-${process.platform}.png`;

/**
 * The pictures a test took among those written meanwhile. With other tests
 * running in parallel, "written since" holds their pictures too, so it keeps
 * only the ones named for this test: `<name>[-light|-dark]<suffix>`. A test
 * whose pictures aren't named for it (several shots, another name) keeps
 * all of them, the less exact answer.
 */
export function ownPngs(pngs: string[], name: string, suffix: string): string[] {
  const own = pngs.filter((rel) => {
    const file = path.basename(rel);
    if (!file.startsWith(name) || !file.endsWith(suffix)) return false;
    const middle = file.slice(name.length, file.length - suffix.length);
    return middle === '' || middle === '-light' || middle === '-dark';
  });
  return own.length > 0 ? own : pngs;
}

/**
 * Writes the test's line, if it took a shot.
 *
 * @param page the test's page, as the test left it
 * @param info the test's info
 * @param since when the test started, in ms
 * @param base the app's root (the working directory)
 * @param shots the folder the app's screenshots are written to
 */
export async function recordCoverage(
  page: Page & { url(): string },
  info: TestInfoLike,
  since: number,
  base = '.',
  shots = SHOTS,
): Promise<void> {
  const note = (type: string) => info.annotations.find((a) => a.type === type);
  // A generated test writes a line for each shot itself (generate.ts).
  if (note('generated')) return;
  const pngs = pngsSince(base, shots, since);
  if (pngs.length === 0) return;
  const where = new URL(page.url(), 'http://app.test').pathname;
  const line = {
    name: info.title,
    path: where,
    open: await openNow(page),
    pngs: ownPngs(pngs, info.title, suffixOf(info.project)),
    generated: false,
    why: note('why')?.description,
  };
  writeLine(base, info.parallelIndex, line);
}

export interface Line {
  name: string;
  path: string;
  open: { role: string; name: string }[];
  pngs: string[];
  generated: boolean;
  why?: string;
}

/** Appends one line to the worker's sidecar file. */
export function writeLine(base: string, worker: number, line: Line): void {
  mkdirSync(path.join(base, SIDE), { recursive: true });
  appendFileSync(path.join(base, SIDE, `shots-${worker}.jsonl`), `${JSON.stringify(line)}\n`);
}
