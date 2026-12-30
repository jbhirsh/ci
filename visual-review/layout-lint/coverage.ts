// The coverage gate: all html the feature adds over main must appear in some reviewed state. Jess's
// rule: "all new html text/features should be included in the review page". So a list omitting the
// Time menu or Players control fails.
//
//   node <ci clone>/visual-review/layout-lint/cli.ts coverage states.json
//   (`cli.ts run states.json` runs it too, after every state, when no --only narrows the run)

import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { launch, runSteps } from './capture.ts';
import type { Browser } from './capture.ts';
import { INVENTORY, inventoryKey, taken } from './inventory.ts';
import type { Entry } from './inventory.ts';
import { limited } from './limit.ts';

export type { Entry } from './inventory.ts';
import { readResult } from './result.ts';
import { addressOf } from './state.ts';
import type { Manifest } from './manifest.ts';
import { must } from '../../lib/must.ts';

type Size = { width: number; height: number };
export type Coverage = { failures: string[]; checked: number };

/** A name as compared: its words only, lower case, so "Time: Any" holds "time" and "Filters · 3" is "Filters 3". */
export const norm = (s: string): string =>
  s
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();

/**
 * What the build has that main hasn't, one entry for each name (a control's role wins over plain
 * text). A name main has, in any role, is not new.
 *
 * @param build the build's entries
 * @param main main's entries
 */
/**
 * String literals in the build's code but not main's: the feature's words, from code, not from
 * states opened. A sentence built from pieces is main's in any state.
 *
 * @param build build scripts' text
 * @param main main scripts' text
 */
export function newLiterals(build: string, main: string): string[] {
  const old = stringsOf(main);
  return [...stringsOf(build)].filter((t) => !old.has(t));
}

/** Where one read of the code is: the next character, the last one that counted, and the open template holes. */
type Cursor = {
  code: string;
  i: number;
  prev: string;
  /** the braces open in this hole, and the counts of those outside it */
  depth: number;
  holes: number[];
  add: (text: string) => void;
};

/** A template read to its closing backtick, or to a hole, which is read as code in turn. */
function readTemplate(at: Cursor) {
  const { code, add } = at;
  let piece = '';
  while (at.i < code.length) {
    const c = code[at.i];
    if (c === '\\') {
      piece += code[at.i + 1] ?? '';
      at.i += 2;
    } else if (c === '`') {
      add(piece);
      at.i++;
      return;
    } else if (c === '$' && code[at.i + 1] === '{') {
      add(piece);
      at.i += 2;
      at.holes.push(at.depth);
      at.depth = 0;
      return;
    } else {
      piece += c;
      at.i++;
    }
  }
}

/** A quoted string, to its quote or the line's end. */
function readQuoted(at: Cursor, quote: string) {
  const { code } = at;
  let s = '';
  at.i++;
  while (at.i < code.length && code[at.i] !== quote && code[at.i] !== '\n') {
    if (code[at.i] === '\\') at.i++;
    s += code[at.i] ?? '';
    at.i++;
  }
  at.i++;
  at.add(s);
  at.prev = quote;
}

/** A regular expression: to its closing slash, outside a class. */
function skipRegex(at: Cursor) {
  const { code } = at;
  let inClass = false;
  at.i++;
  while (at.i < code.length && (code[at.i] !== '/' || inClass) && code[at.i] !== '\n') {
    if (code[at.i] === '\\') at.i++;
    else if (code[at.i] === '[') inClass = true;
    else if (code[at.i] === ']') inClass = false;
    at.i++;
  }
  at.i++;
  at.prev = '/';
}

/** A comment from here, skipped whole; false when this is not one. */
function skipComment(at: Cursor): boolean {
  const { code, i } = at;
  if (code[i] !== '/') return false;
  if (code[i + 1] === '/') {
    while (at.i < code.length && code[at.i] !== '\n') at.i++;
    return true;
  }
  if (code[i + 1] !== '*') return false;
  const end = code.indexOf('*/', i + 2);
  at.i = end < 0 ? code.length : end + 2;
  return true;
}

/** Any other character, counting braces so a hole's closing one returns to its template. */
function readPlain(at: Cursor, c: string) {
  if (c === '}' && at.depth === 0 && at.holes.length) {
    at.depth = at.holes.pop() as number;
    at.i++;
    readTemplate(at);
    at.prev = '`';
    return;
  }
  if (c === '{') at.depth++;
  if (c === '}') at.depth--;
  if (!/\s/.test(c)) at.prev = c;
  at.i++;
}

/** Reads the next string, comment, regular expression or character. */
function step(at: Cursor) {
  const c = must(at.code[at.i]);
  if (c === '"' || c === "'") readQuoted(at, c);
  else if (c === '`') {
    at.i++;
    readTemplate(at);
    at.prev = '`';
  } else if (skipComment(at)) return;
  else if (c === '/' && /[(,=:[!&|?{};+\-*%<>~^]|^$/.test(at.prev)) skipRegex(at);
  else readPlain(at, c);
}

/**
 * A script's string literals and template pieces, via a small scanner knowing comments, escapes,
 * nested templates and regexes. Minified bundles nest quotes, so a raw-text pattern pairs them
 * wrongly.
 *
 * @param code the script's text
 */
export function stringsOf(code: string): Set<string> {
  const out = new Set<string>();
  const add = (t: string) => {
    const x = t.trim();
    if (x.length >= 4 && /\p{L}{3}/u.test(x)) out.add(x);
  };
  const at: Cursor = { code, i: 0, prev: '', depth: 0, holes: [], add };
  while (at.i < code.length) step(at);
  return out;
}

/**
 * A name is new html when it holds a 10-plus-character literal only the build has. Counts or game names inside don't
 * matter.
 */
export function holdsNewLiteral(name: string, fresh: readonly string[]): boolean {
  const n = norm(name);
  return fresh.some((t) => {
    const k = norm(t);
    return k.length >= 10 && ` ${n} `.includes(` ${k} `);
  });
}

/** The text of the scripts main's page loads: what its html can say, whichever state shows it. */
export async function mainSource(url: string): Promise<string> {
  const base = new URL(addressOf(url));
  const html = await (await fetch(base)).text();
  const todo = [...html.matchAll(/(?:src|href)="([^"]+\.js)"/g)].map((m) => new URL(must(m[1]), base));
  const seen = new Set<string>();
  const texts: string[] = [];
  // a route's code is its own chunk, named in the script that loads it: follow those too
  while (todo.length && seen.size < 200) {
    const u = todo.shift() as URL;
    if (seen.has(u.href)) continue;
    seen.add(u.href);
    const res = await fetch(u);
    if (!res.ok) continue;
    const text = await res.text();
    texts.push(text);
    for (const m of text.matchAll(/["'`](\.{0,2}\/?[\w./-]+\.js)["'`]/g)) todo.push(new URL(must(m[1]), u));
  }
  return texts.join('\n');
}

export function newEntries(build: readonly Entry[], main: readonly Entry[]): Entry[] {
  const old = new Set(main.map((e) => norm(e.name)));
  const found = new Map<string, Entry>();
  for (const e of build) {
    const k = norm(e.name);
    if (!k || old.has(k)) continue;
    const had = found.get(k);
    if (!had || (had.role === 'text' && e.role !== 'text')) found.set(k, e);
  }
  return [...found.values()];
}

/**
 * The new entries no state shows. A label shows a name if equal or containing it as whole words.
 * Acknowledged names are left out.
 *
 * @param fresh new entries
 * @param labels measured on any build screen
 * @param acknowledged name to reason
 * @returns failure lines
 */
export function uncovered(
  fresh: readonly Entry[],
  labels: readonly string[],
  acknowledged: Record<string, string> = {},
): string[] {
  // a number is any number: "Show 2 more keywords" is shown by a row that says "Show 3 more keywords"
  const nn = (s: string) => norm(s).replace(/\d+/g, '#');
  const shown = labels.map((l) => ` ${nn(l)} `);
  const said = new Set(Object.keys(acknowledged).map(nn));
  const has = (name: string) => shown.some((l) => l.includes(` ${nn(name)} `));
  return fresh
    .filter((e) => !said.has(nn(e.name)) && !has(e.name))
    .map(
      (e) => `coverage: "${e.name}" is new in the build (a ${e.role}) and no state shows it: add a state that opens it`,
    );
}

/** Refuses a manifest's `coverageNotShown` that isn't names with a reason. */
export function checkAcknowledged(file: string, v: unknown): Record<string, string> {
  if (v === undefined) return {};
  const ok =
    !!v &&
    typeof v === 'object' &&
    !Array.isArray(v) &&
    Object.values(v as Record<string, unknown>).every((r) => typeof r === 'string' && /[A-Za-z]{3}/.test(r));
  if (!ok)
    throw new Error(
      `${file}: "coverageNotShown" is { "<name>": "<why no screen can show it>" }, each with a reason in words`,
    );
  return v as Record<string, string>;
}

async function inventory(
  open: () => Promise<Browser>,
  url: string,
  {
    steps,
    width,
    height,
    lenient,
  }: { steps: Parameters<typeof runSteps>[1]; width: number; height: number; lenient: boolean },
): Promise<Entry[]> {
  return limited(async () => {
    const browser = await open();
    try {
      const page = await browser.newPage({
        viewport: { width, height },
        deviceScaleFactor: 1,
        colorScheme: 'dark',
      });
      await page.goto(addressOf(url));
      await runSteps(page, steps, lenient);
      return await page.evaluate<Entry[]>(INVENTORY);
    } finally {
      await browser.close();
    }
  });
}

/** Every label measured on a build screen of any state in `dir`. */
export function measuredLabels(dir: string): string[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((f) => f.endsWith('-lint.json'))
    .flatMap((f) => {
      const b = readResult(path.join(dir, f)).build;
      return b.items.map((i) => i.label);
    })
    .filter(Boolean);
}

/**
 * Compares each state's build with main's, and the new html with what the states measured.
 *
 * @param m the manifest, with its states' results already in `m.out`
 * @param acknowledged the manifest's `coverageNotShown`
 * @param open the browser, replaced in tests
 */
export async function checkCoverage(
  m: Manifest,
  acknowledged: Record<string, string> = {},
  open: () => Promise<Browser> = launch,
): Promise<Coverage> {
  // Each state naming a `main` opens in build and main; nothing else is clicked, so hidden menus
  // still count. The DOM gives every accessible control and text.
  const withMain = m.states.filter((s) => s.main);
  if (withMain.length === 0)
    return {
      failures: [
        'coverage: no state names a "main", so nothing can be compared: set "main" on the states that show the feature',
      ],
      checked: 0,
    };
  // main's html is every page main shows in any state, and its first page. A name anywhere in main
  // isn't new, whatever filter or sort
  const build: Entry[] = [];
  const main: Entry[] = [];
  const seen = new Set<string>();
  const read = async (into: Entry[], url: string, steps: Parameters<typeof runSteps>[1], s: Size, lenient = false) => {
    const key = inventoryKey(addressOf(url), steps, s.width, s.height, { lenient });
    if (seen.has(key)) return;
    seen.add(key);
    // read while `run` captured the state, when it did (inventory.ts)
    const got = taken.get(key);
    into.push(...(got ?? (await inventory(open, url, { steps, width: s.width, height: s.height, lenient }))));
  };
  await Promise.all(
    withMain.flatMap((s) => {
      const size = { width: s.width ?? 402, height: s.height ?? 874 };
      return [
        read(build, s.url, s.steps ?? [], size),
        read(main, s.main as string, s.mainSteps ?? s.steps ?? [], size),
        read(main, s.main as string, [], size),
        // the build's steps run on main too, skipping missing controls: main in as near the same state as
        // possible
        read(main, s.main as string, s.steps ?? [], size, true),
      ];
    }),
  );
  const checked = build.length;
  const sourceOf = async (pick: (s: (typeof withMain)[number]) => string) =>
    (await Promise.all([...new Set(withMain.map(pick))].map((u) => mainSource(u).catch(() => '')))).join('\n');
  const [mainText, buildText] = await Promise.all([sourceOf((s) => s.main as string), sourceOf((s) => s.url)]);
  const lits = newLiterals(buildText, mainText);
  // with readable code, a name is new only with a build-added literal; else the page comparison stands
  const fresh = newEntries(build, main).filter((e) => !buildText || holdsNewLiteral(e.name, lits));
  return { failures: uncovered(fresh, measuredLabels(m.out), acknowledged), checked };
}

const file = (dir: string) => path.join(dir, 'coverage.json');

/**
 * Writes what the last coverage check found, for `page` to read. Each new name must be in a build
 * screen's labels or `coverageNotShown`; `cli.ts page` refuses to write past a failure.
 */
export const writeCoverage = (dir: string, c: Coverage) => writeFileSync(file(dir), JSON.stringify(c, null, 1));

/** The failures the last check wrote, or none when it never ran. */
export function coverageFailures(dir: string): string[] {
  try {
    const c = JSON.parse(readFileSync(file(dir), 'utf8')) as Partial<Coverage>;
    return Array.isArray(c.failures) ? c.failures.filter((f) => typeof f === 'string') : [];
  } catch {
    return [];
  }
}

/** Runs the check, writes its result, prints it. Returns 1 when anything is not shown. */
export async function runCoverage(
  m: Manifest,
  acknowledged: Record<string, string> = {},
  open?: () => Promise<Browser>,
): Promise<number> {
  const c = await checkCoverage(m, acknowledged, open);
  writeCoverage(m.out, c);
  console.log(
    c.failures.length
      ? `coverage\n${c.failures.map((f) => `  ${f}`).join('\n')}`
      : `coverage: every new name in the build is shown by a state (${c.checked} read)`,
  );
  return c.failures.length ? 1 : 0;
}
