// The visual run's side of the coverage check (ci#317, step 2): after each
// test, one line says which page and pop-ups the shots it took are of, and
// where its labelled parts are (the before-and-after page, ci#379, names a
// change by the part it is in).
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
// test's start), and the screen's labelled parts (dialogs, toolbars, menus,
// regions, anything with an accessible name or `data-lint-name`) as boxes in
// CSS pixels, with the viewport's width. A test with `annotation: { type: 'generated' }` is a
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

type Part = { name: string; x: number; y: number; w: number; h: number };
type Parts = { width?: number; parts?: Part[] };

// An expression, not a function: a source sent into the page must survive instrumentation.
const PARTS = `(() => {
  const roles = { dialog: 'dialog', alertdialog: 'dialog', toolbar: 'toolbar', navigation: 'navigation', menu: 'menu', listbox: 'list', tablist: 'tabs', search: 'search', banner: 'header', contentinfo: 'footer' };
  const tags = { DIALOG: 'dialog', NAV: 'navigation', HEADER: 'header', FOOTER: 'footer' };
  const found = document.querySelectorAll('[data-lint-name], [aria-label], [aria-labelledby], [role], dialog, nav, header, footer');
  const parts = [];
  for (const el of found) {
    const role = el.getAttribute('role');
    const kind = roles[role] || tags[el.tagName] || (role === 'region' || role === 'group' || el.hasAttribute('data-lint-name') ? 'part' : '');
    if (!kind) continue;
    const r = el.getBoundingClientRect();
    if (r.width <= 0 || r.height <= 0 || r.bottom <= 0 || r.right <= 0 || r.top >= innerHeight || r.left >= innerWidth) continue;
    if (getComputedStyle(el).visibility === 'hidden') continue;
    const labelled = el.getAttribute('aria-labelledby');
    const byId = labelled ? labelled.split(/\\s+/).map((id) => document.getElementById(id)?.textContent ?? '').join(' ') : '';
    const own = el.getAttribute('data-lint-name') || el.getAttribute('aria-label') || byId;
    const name = (own || (kind === 'part' ? '' : kind)).replace(/\\s+/g, ' ').trim().slice(0, 60);
    if (name) parts.push({ name, x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height) });
    if (parts.length >= 80) break;
  }
  return { width: innerWidth, parts };
})()`;

/** The screen's labelled parts. Only the page before-and-after names by them, so a failure leaves them out. */
export async function partsNow(page: Page): Promise<Parts> {
  try {
    const at = (await page.evaluate(PARTS)) as Parts | undefined;
    return { width: at?.width, parts: at?.parts };
  } catch {
    return {};
  }
}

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
  const own = pngs.filter((rel) => isOwn(rel, name, suffix));
  return own.length > 0 ? own : pngs;
}

/** Whether a picture is named for the test: `<name>[-light|-dark]<suffix>`. */
function isOwn(rel: string, name: string, suffix: string): boolean {
  const file = path.basename(rel);
  if (!file.startsWith(name) || !file.endsWith(suffix)) return false;
  const middle = file.slice(name.length, file.length - suffix.length);
  return middle === '' || middle === '-light' || middle === '-dark';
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
  const suffix = suffixOf(info.project);
  const own = ownPngs(pngs, info.title, suffix);
  // Parts are read as the test ends: they describe its pictures only when those are of one
  // screen, named for the test.
  const oneScreen = own.every((rel) => isOwn(rel, info.title, suffix));
  const line = {
    name: info.title,
    path: where,
    open: await openNow(page),
    pngs: own,
    generated: false,
    why: note('why')?.description,
    ...(oneScreen ? await partsNow(page) : {}),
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
  width?: number;
  parts?: Part[];
}

/** Appends one line to the worker's sidecar file. */
export function writeLine(base: string, worker: number, line: Line): void {
  mkdirSync(path.join(base, SIDE), { recursive: true });
  appendFileSync(path.join(base, SIDE, `shots-${worker}.jsonl`), `${JSON.stringify(line)}\n`);
}
