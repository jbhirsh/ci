// The coverage gate: everything the feature adds to the app's html, relative to main, must appear in
// at least one state of the review (Jess's rule: "all new html text/features should be included in
// the review page"). A state list that omits the Time menu or the Players control fails here, found
// by the tool, not by the owner.
//
//   node <ci clone>/visual-review/layout-lint/cli.ts coverage states.json
//   (`cli.ts run states.json` runs it too, after every state, when no --only narrows the run)
//
// How: each state that names a `main` is opened in the build (its `url` and `steps`) and in main
// (`main` and `mainSteps`, else `steps`); nothing else is clicked, so a menu that is in the html
// but hidden until opened is found. From the DOM, not the picture, it takes every accessible
// control and piece of text: `[role]`, buttons, links, inputs (aria-label, placeholder, their
// label), headings, options, `[data-dd]` menus, and the page's own text. What the build has and
// main hasn't is the new html. Each new name must be in the union of the measured items' labels
// of every state's build screen (`<state>-lint.json`), or be acknowledged in the manifest's
// `"coverageNotShown": { "<name>": "<reason>" }` (a reason in words, for what no screen can show).
// What is left is written to `<out>/coverage.json`, which `cli.ts page` refuses to write a page
// past. A name already in main (any role) is not new, whatever its role in the build.

import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { launch, runSteps } from './capture.ts';
import type { Browser } from './capture.ts';
import { limited } from './limit.ts';
import { readResult } from './result.ts';
import { addressOf } from './state.ts';
import type { Manifest } from './run.ts';

export type Entry = { role: string; name: string };
type Size = { width: number; height: number };
export type Coverage = { failures: string[]; checked: number };

/** Run in the page: every accessible role and name, and the page's text, hidden or not. */
export const INVENTORY = `(() => {
  const out = [];
  const clean = (s) => (s || '').replace(/\\s+/g, ' ').trim().slice(0, 120);
  const NAMED_BY_TEXT = new Set(['button', 'link', 'option', 'heading', 'radio', 'checkbox', 'tab', 'menuitem', 'menuitemradio', 'menuitemcheckbox', 'switch', 'summary']);
  const IMPLICIT = { button: 'button', summary: 'summary', select: 'combobox', textarea: 'textbox', option: 'option', h1: 'heading', h2: 'heading', h3: 'heading', h4: 'heading', h5: 'heading', h6: 'heading' };
  const roleOf = (el) => {
    const r = el.getAttribute('role');
    if (r) return r.split(' ')[0];
    const t = el.tagName.toLowerCase();
    if (t === 'a') return el.hasAttribute('href') ? 'link' : '';
    if (t === 'input') { const ty = (el.getAttribute('type') || 'text').toLowerCase(); return ty === 'checkbox' || ty === 'radio' ? ty : ty === 'button' || ty === 'submit' ? 'button' : 'textbox'; }
    return IMPLICIT[t] || (el.hasAttribute('data-dd') ? 'menu' : '');
  };
  const nameOf = (el, role) => {
    const al = el.getAttribute('aria-label');
    if (al) return clean(al);
    const lb = el.getAttribute('aria-labelledby');
    if (lb) return clean(lb.split(' ').map((i) => (document.getElementById(i) || {}).textContent || '').join(' '));
    const t = el.tagName.toLowerCase();
    if (t === 'input' || t === 'textarea' || t === 'select') {
      const l = el.id && document.querySelector('label[for="' + CSS.escape(el.id) + '"]');
      return clean(el.getAttribute('placeholder') || (l && l.textContent) || (el.closest('label') || {}).textContent || el.getAttribute('title'));
    }
    if (NAMED_BY_TEXT.has(role)) return clean(el.textContent) || clean(el.getAttribute('title'));
    return clean(el.getAttribute('data-dd') || el.getAttribute('title'));
  };
  for (const el of document.body.querySelectorAll('*')) {
    if (el.closest('script,style,template,noscript,svg')) continue;
    const role = roleOf(el);
    if (role) { const name = nameOf(el, role); if (name) out.push({ role, name }); }
    const own = clean([...el.childNodes].filter((n) => n.nodeType === 3).map((n) => n.textContent).join(' '));
    if (own) out.push({ role: 'text', name: own });
  }
  return out;
})()`;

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
 * The string literals a build's code has that main's code lacks: the words the feature added, found
 * from the code and not from which states a run happens to open (a sentence built from pieces,
 * "No " + a noun + " match your filters.", is main's own whichever state shows it).
 *
 * @param build the text of the build's scripts
 * @param main the text of main's scripts
 */
export function newLiterals(build: string, main: string): string[] {
  const old = stringsOf(main);
  return [...stringsOf(build)].filter((t) => !old.has(t));
}

/**
 * The text of a script's string literals and template pieces (between its `${}` holes), read with
 * a small scanner that knows comments, escapes, nested templates and regular expressions: a
 * minified bundle puts quotes inside strings and strings inside templates, so a pattern over the
 * raw text pairs them wrongly.
 *
 * @param code the script's text
 */
export function stringsOf(code: string): Set<string> {
  const out = new Set<string>();
  const add = (t: string) => {
    const x = t.trim();
    if (x.length >= 4 && /\p{L}{3}/u.test(x)) out.add(x);
  };
  // a template is read to its closing backtick, its holes read as code in turn (the stack of open holes)
  const holes: number[] = [];
  let depth = 0;
  let i = 0;
  let prev = '';
  const readTemplate = () => {
    let piece = '';
    while (i < code.length) {
      const c = code[i];
      if (c === '\\') {
        piece += code[i + 1] ?? '';
        i += 2;
      } else if (c === '`') {
        add(piece);
        i++;
        return;
      } else if (c === '$' && code[i + 1] === '{') {
        add(piece);
        i += 2;
        holes.push(depth);
        depth = 0;
        return;
      } else {
        piece += c;
        i++;
      }
    }
  };
  while (i < code.length) {
    const c = code[i];
    if (c === '"' || c === "'") {
      let s = '';
      i++;
      while (i < code.length && code[i] !== c && code[i] !== '\n') {
        if (code[i] === '\\') i++;
        s += code[i] ?? '';
        i++;
      }
      i++;
      add(s);
      prev = c;
    } else if (c === '`') {
      i++;
      readTemplate();
      prev = '`';
    } else if (c === '/' && code[i + 1] === '/') {
      while (i < code.length && code[i] !== '\n') i++;
    } else if (c === '/' && code[i + 1] === '*') {
      const end = code.indexOf('*/', i + 2);
      i = end < 0 ? code.length : end + 2;
    } else if (c === '/' && /[(,=:[!&|?{};+\-*%<>~^]|^$/.test(prev)) {
      // a regular expression: to its closing slash, outside a class
      let inClass = false;
      i++;
      while (i < code.length && (code[i] !== '/' || inClass) && code[i] !== '\n') {
        if (code[i] === '\\') i++;
        else if (code[i] === '[') inClass = true;
        else if (code[i] === ']') inClass = false;
        i++;
      }
      i++;
      prev = '/';
    } else {
      if (c === '{') depth++;
      if (c === '}') {
        if (depth === 0 && holes.length) {
          depth = holes.pop() as number;
          i++;
          readTemplate();
          prev = '`';
          continue;
        }
        depth--;
      }
      if (!/\s/.test(c)) prev = c;
      i++;
    }
  }
  return out;
}

/** A name is new html when it holds a literal of 10 or more characters only the build's code has (a count or a game's name inside it does not matter). */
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
  const todo = [...html.matchAll(/(?:src|href)="([^"]+\.js)"/g)].map((m) => new URL(m[1], base));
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
    for (const m of text.matchAll(/["'`](\.{0,2}\/?[\w./-]+\.js)["'`]/g))
      todo.push(new URL(m[1], u));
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
 * The new entries no state shows: a name is shown when a measured label is that name, or holds
 * it as whole words (a row's label "Time: Any" shows "Time"). Names the manifest acknowledges
 * with a reason are left out.
 *
 * @param fresh the new entries
 * @param labels every label measured on a build screen of any state
 * @param acknowledged name to reason
 * @returns one failure line for each entry not shown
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
      (e) =>
        `coverage: "${e.name}" is new in the build (a ${e.role}) and no state shows it: add a state that opens it`,
    );
}

/** Refuses a manifest's `coverageNotShown` that isn't names with a reason. */
export function checkAcknowledged(file: string, v: unknown): Record<string, string> {
  if (v === undefined) return {};
  const ok =
    !!v &&
    typeof v === 'object' &&
    !Array.isArray(v) &&
    Object.values(v).every((r) => typeof r === 'string' && /[A-Za-z]{3}/.test(r));
  if (!ok)
    throw new Error(
      `${file}: "coverageNotShown" is { "<name>": "<why no screen can show it>" }, each with a reason in words`,
    );
  return v as Record<string, string>;
}

async function inventory(
  open: () => Promise<Browser>,
  url: string,
  steps: Parameters<typeof runSteps>[1],
  width: number,
  height: number,
  lenient = false,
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
  const withMain = m.states.filter((s) => s.main);
  if (withMain.length === 0)
    return {
      failures: [
        'coverage: no state names a "main", so nothing can be compared: set "main" on the states that show the feature',
      ],
      checked: 0,
    };
  // main's html is every page main shows in any state (and its first page): a name main has
  // anywhere is not new, whatever filter or sort the build's state had on
  const build: Entry[] = [];
  const main: Entry[] = [];
  const seen = new Set<string>();
  const read = async (
    into: Entry[],
    url: string,
    steps: Parameters<typeof runSteps>[1],
    s: Size,
    lenient = false,
  ) => {
    const key = JSON.stringify([url, steps, s.width, s.height, lenient]);
    if (seen.has(key)) return;
    seen.add(key);
    into.push(...(await inventory(open, url, steps, s.width, s.height, lenient)));
  };
  await Promise.all(
    withMain.flatMap((s) => {
      const size = { width: s.width ?? 402, height: s.height ?? 874 };
      return [
        read(build, s.url, s.steps ?? [], size),
        read(main, s.main as string, s.mainSteps ?? s.steps ?? [], size),
        read(main, s.main as string, [], size),
        // the build's own steps on main too, each skipped where main has no such control: main in the same state as far as it can reach it
        read(main, s.main as string, s.steps ?? [], size, true),
      ];
    }),
  );
  const checked = build.length;
  const sourceOf = async (pick: (s: (typeof withMain)[number]) => string) =>
    (
      await Promise.all([...new Set(withMain.map(pick))].map((u) => mainSource(u).catch(() => '')))
    ).join('\n');
  const [mainText, buildText] = await Promise.all([
    sourceOf((s) => s.main as string),
    sourceOf((s) => s.url),
  ]);
  const lits = newLiterals(buildText, mainText);
  // where the code could be read, a name is new html only when it holds a literal the build's code added; where it could not, the page's own comparison stands
  const fresh = newEntries(build, main).filter((e) => !buildText || holdsNewLiteral(e.name, lits));
  return { failures: uncovered(fresh, measuredLabels(m.out), acknowledged), checked };
}

const file = (dir: string) => path.join(dir, 'coverage.json');

/** Writes what the last coverage check found, for `page` to read. */
export const writeCoverage = (dir: string, c: Coverage) =>
  writeFileSync(file(dir), JSON.stringify(c, null, 1));

/** The failures the last check wrote, or none when it never ran. */
export function coverageFailures(dir: string): string[] {
  try {
    const c = JSON.parse(readFileSync(file(dir), 'utf8')) as Partial<Coverage>;
    return Array.isArray(c.failures) ? c.failures.filter((f) => typeof f === 'string') : [];
  } catch {
    return [];
  }
}

/** Runs the check, writes its result, prints it. @returns 1 when anything is not shown */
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
