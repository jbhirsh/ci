// Generated shots (ci#317): everything the crawl finds, in each project and theme. Synced into each
// app and run by `coverage.spec.ts`.
//
// - A shot that can't be taken goes to `offered-<worker>.json`, for compare.ts.
// - It and the checks' findings fail the test once every other shot is written (faults).
// - `VISUAL_CRAWL_SLICE` ("1/2") divides the shots and checks, not the crawl.
// - Runs can share one crawl (`sharedOf`): only one searches.
// - `retrace` replays failed screens with recording on.

import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { stripVTControlCharacters } from 'node:util';
import { crawl, onPages, replay } from './crawl.ts';
import { shotName } from './keys.ts';
import type { Owner } from './owner.ts';
import type { Crawl, Offered, Page, Seams } from './crawl.ts';
import { SIDE, SHOTS, isOwn, ownPngs, partsNow, pngsSince, writeLine } from './record.ts';
import { crashLine } from './progress.ts';
import { must } from '../lib/must.ts';

/** One GraphQL answer the visual run's stubs gave: the operation as sent and the `data` it returned (fixture.ts reads them). */
export interface Answer {
  query: string;
  data: unknown;
}

/** The part of a Playwright response the answers recorder reads. */
export interface Response {
  request(): { method(): string; postData(): string | null };
  json(): Promise<unknown>;
}

/**
 * Records each GraphQL operation sent and the stubbed `data` answered, for fixture.ts's check.
 * An answer given while `keep` says no is left out.
 */
export function recordAnswers(
  page: { on(event: 'response', cb: (r: Response) => void): void },
  keep: () => boolean = () => true,
) {
  const pending: Promise<Answer | undefined>[] = [];
  page.on('response', (response) => {
    if (response.request().method() !== 'POST' || !keep()) return;
    let query: unknown;
    try {
      query = (JSON.parse(response.request().postData() ?? '') as { query?: unknown }).query;
    } catch {
      // A body that is not JSON carries no query.
    }
    if (typeof query !== 'string') return;
    pending.push(
      response.json().then(
        (body) => ({ query, data: (body as { data?: unknown } | null)?.data }),
        () => undefined,
      ),
    );
  });
  return async (): Promise<Answer[]> => {
    const all = (await Promise.all(pending)).filter((a): a is Answer => Boolean(a));
    return [...new Map(all.map((a) => [JSON.stringify(a), a])).values()];
  };
}

/** Every page's answers, each distinct one once. */
function merged(all: readonly Answer[][]): Answer[] {
  return [...new Map(all.flat().map((a) => [JSON.stringify(a), a])).values()];
}

/** Runs what is handed in for 0, 1, 2 and on, in that order. Each runs once all before it have. */
function inOrder(): (i: number, run: () => void) => void {
  const waiting = new Map<number, () => void>();
  let next = 0;
  return (i, run) => {
    waiting.set(i, run);
    for (let due = waiting.get(next); due; due = waiting.get(next)) {
      waiting.delete(next++);
      due();
    }
  };
}

/** How many pages an app with `another` crawls and shoots on: a runner's 4 cores hold them. */
const PAGES = 3;

/** What an app gives the generator: its own helpers, which know its stubs, themes and screenshot settings. */
export interface Adapter<P extends Page> {
  /** the folder the app's screenshots are written to (default `visual-shots`) */
  shots?: string;
  themes: readonly string[];
  /** stubs and the theme, before a load (called with the owner session when `owner` is true) */
  prepare(page: P, theme: string): Promise<void>;
  /** the page is settled for a shot */
  ready(page: P): Promise<void>;
  /**
   * one more page, in a context of its own, stubbed as `page` is. Its stray calls and errors fail the
   * test too. With it, the crawl and the shots run on several pages at once.
   */
  another?(page: P): Promise<P>;
  /** takes the shot: the app's own helper, writing the file named for `name` */
  shoot(page: P, name: string): Promise<void>;
  /**
   * The localStorage of a used device (key to value). The crawl probes each page with it too (crawl.ts,
   * pass 3), so pop-ups only saved data opens are shot. Absent: first visits only.
   */
  saved?: Readonly<Record<string, string>>;
  /**
   * what the page and its `another`s have done that fails the test once it ends, such as an
   * unstubbed call. A screen during which the list grew is replayed for a trace.
   */
  strays?(page: P): readonly string[];
  /** shoot every page of every route and what it opens (crawl.ts `everyPage`), not a sample */
  everyPage?: boolean;
  /** how the loaded page becomes the owner's (owner.ts): her screens are shot too. Absent: a visitor's only */
  owner?: {
    switch(page: P): Promise<void>;
    settled(page: P): Promise<void>;
    paths?: readonly string[];
  };
}

/** One check of a generated shot's page. */
export interface Check<P extends Page> {
  /** once per theme (its colours differ); without, once a state, on the first theme's page */
  everyTheme?: boolean;
  /**
   * once a state, after every other check, on the last theme's page. It is for a check that changes
   * the page. A resize, say, closes a pop-up.
   */
  atEnd?: boolean;
  /** called once with each page, before its first load, for what a check records as the page loads */
  watch?(page: P): void;
  /** what is wrong with the page as it was shot (`name`), as the text to show; empty when nothing is */
  find(page: P, name: string): Promise<string>;
}

/** The most failed screens replayed: each costs about what its shot and checks did. */
export const MAX_TRACES = 5;

/** A limit only ending a replay that hangs. */
const REPLAY_LIMIT_MS = 120_000;

/** The parts of Playwright's test info a trace goes to. */
export interface Traced {
  outputPath(...parts: string[]): string;
  attachments: { name: string; contentType: string; path?: string }[];
}

/** The parts of a Playwright page a replay makes, beyond the crawl's. */
interface Recorded {
  context(): {
    tracing: {
      start(options: { screenshots: boolean; snapshots: boolean }): Promise<void>;
      stop(options: { path: string }): Promise<void>;
    };
  };
  screenshot(options: { animations: 'disabled'; caret: 'hide' }): Promise<unknown>;
}

/** A screen that failed the test, and how. */
interface Failure<T> {
  name: string;
  key: string;
  found: string;
  shot: T;
}

/** The screens to replay: one of each key first, as a key's themes mostly fail alike. */
export function toReplay<T extends { key: string }>(all: readonly T[], max = MAX_TRACES): { chosen: T[]; rest: T[] } {
  const seen = new Set<string>();
  const first: T[] = [];
  const again: T[] = [];
  for (const one of all) {
    (seen.has(one.key) ? again : first).push(one);
    seen.add(one.key);
  }
  const ordered = [...first, ...again];
  return { chosen: ordered.slice(0, max), rest: ordered.slice(max) };
}

/** Rejects when `run` takes longer than `ms`. */
async function within<T>(ms: number, run: Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const hung = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Hung(`it was still running after ${ms / 1000} s`)), ms);
  });
  try {
    return await Promise.race([run, hung]);
  } finally {
    clearTimeout(timer);
  }
}

/** A replay that never ended. It still drives the page, so no other can follow it. */
class Hung extends Error {}

const said = (error: unknown) => String(error instanceof Error ? error.message : error).slice(0, 300);

/** What a traced replay did: how it compares with the failure, or why there is none. */
function compared(again: string, found: string): string {
  if (!again) return 'the replay did not reproduce the failure, so its trace shows a screen that passed';
  return again === found ? 'the replay failed the same way' : `the replay failed differently:\n${again}`;
}

/** Replays one failure with tracing on and attaches the trace. */
async function replayTraced<T, R extends Recorded>(
  {
    page,
    run,
    info,
    limit,
  }: {
    page: () => Promise<R>;
    run: (failure: Failure<T>, on: R) => Promise<string>;
    info: Traced;
    limit: number;
  },
  { failure, file, found }: { failure: Failure<T>; file: string; found: string },
): Promise<{ outcome: string; hung: boolean }> {
  try {
    // Asked each time: a crash in one replay leaves the next a new page, and its context.
    const on = await page();
    const { tracing } = on.context();
    await tracing.start({ screenshots: true, snapshots: true });
    try {
      return { outcome: compared(await within(limit, run(failure, on)), found), hung: false };
    } catch (error) {
      return { outcome: `the replay did not finish: ${said(error)}`, hung: error instanceof Hung };
    } finally {
      await tracing.stop({ path: file });
      info.attachments.push({ name: 'trace', contentType: 'application/zip', path: file });
    }
  } catch (error) {
    return { outcome: `no trace: ${said(error)}`, hung: false };
  }
}

/**
 * Replays each failed screen with tracing on, and attaches the trace as `trace`, which the HTML
 * report opens. It says what each replay found. It never throws: the failure is already the test's.
 */
async function retraceAll<T, R extends Recorded>(
  page: () => Promise<R>,
  failures: readonly Failure<T>[],
  run: (failure: Failure<T>, on: R) => Promise<string>,
  info: Traced,
  limit: number,
): Promise<void> {
  const { chosen, rest } = toReplay(failures);
  for (const [i, failure] of chosen.entries()) {
    const { name, found } = failure;
    const file = info.outputPath('replay', `trace-${name}.zip`);
    const { outcome, hung } = await replayTraced({ page, run, info, limit }, { failure, file, found });
    console.log(`trace ${i + 1} of ${chosen.length}, ${name}: ${outcome}`);
    if (hung) {
      rest.unshift(...chosen.slice(i + 1));
      break;
    }
  }
  if (rest.length)
    console.log(`no trace for ${rest.length} more failed screen(s): ${rest.map((f) => f.name).join(', ')}`);
}

/** The failure for what the checks found: each shot by name, then what is wrong on it. */
function describeBroken(broken: Readonly<Record<string, string>>): string {
  const names = Object.keys(broken);
  return `${names.length} generated shot(s) broke a rule:\n\n${names.map((n) => `${n}\n${broken[n]}`).join('\n\n')}`;
}

/** The keys the app's `visual-coverage.json` excuses with a reason: none when it can't be read. */
function excused(base: string): Set<string> {
  try {
    const file = JSON.parse(readFileSync(path.join(base, 'visual-coverage.json'), 'utf8')) as {
      exceptions?: Record<string, unknown>;
    };
    const reasoned = Object.entries(file.exceptions ?? {}).filter(([, why]) => typeof why === 'string' && why.trim());
    return new Set(reasoned.map(([key]) => key));
  } catch {
    // compare.ts reports a file that is wrong. Here it excuses nothing.
    return new Set();
  }
}

/**
 * What fails the test, or '' when nothing does. An unshot screen would otherwise pass, and show as
 * new on the next PR. A screen with a reasoned exception is left to compare.ts.
 */
export function faults(
  { failed, broken }: { failed: Record<string, string>; broken: Record<string, string> },
  base = '.',
) {
  const skip = excused(base);
  const unshot = Object.entries(failed)
    .filter(([key]) => !skip.has(key))
    .map(([key, why]) => `${key}\n${why}`);
  return [
    unshot.length > 0 ? `${unshot.length} screen(s) the search found were not shot:\n\n${unshot.join('\n\n')}` : '',
    Object.keys(broken).length > 0 ? describeBroken(broken) : '',
  ]
    .filter(Boolean)
    .join('\n\n');
}

/** Runs the checks a shot takes; a check that cannot run counts as broken, never as clean. */
async function check<P extends Page>(
  page: P,
  name: string,
  checks: readonly Check<P>[],
  firstTheme: boolean,
  lastTheme: boolean,
): Promise<string> {
  const found: string[] = [];
  const due = checks.filter((c) => (c.atEnd ? lastTheme : firstTheme || c.everyTheme));
  for (const c of [...due.filter((c) => !c.atEnd), ...due.filter((c) => c.atEnd)]) {
    try {
      found.push(await c.find(page, name));
    } catch (error) {
      const crash = crashLine(name, error);
      if (crash) console.log(crash);
      found.push(`a check did not run: ${String(error instanceof Error ? error.message : error).slice(0, 300)}`);
    }
  }
  return found.filter(Boolean).join('\n');
}

/** The calls of a Playwright page `keepingMotion` makes. */
export interface Moving {
  evaluate(expression: string): Promise<unknown>;
  emulateMedia(options: { reducedMotion: 'reduce' | 'no-preference' }): Promise<void>;
}

/**
 * Runs a reduced-motion check, then restores the page's setting for the next shot. Restored as read,
 * never `null`, which drops the project's `use.reducedMotion`.
 */
export async function keepingMotion<T>(page: Moving, run: () => Promise<T>): Promise<T> {
  const reduced = await page.evaluate("matchMedia('(prefers-reduced-motion: reduce)').matches");
  try {
    return await run();
  } finally {
    await page.emulateMedia({ reducedMotion: reduced ? 'reduce' : 'no-preference' });
  }
}

/** The one call of a Playwright page `registerOnce` wraps. */
export interface Scripted {
  addInitScript(script: unknown, arg?: unknown): Promise<unknown>;
}

/**
 * Registers each distinct init script once. `prepare` runs before every load on one page, which kept
 * every copy, slowing long crawls. A repeated script stays where first added.
 */
export function registerOnce(page: Scripted): void {
  const add = page.addInitScript.bind(page);
  const added = new Map<string, Promise<unknown>>();
  page.addInitScript = (script, arg) => {
    const key = JSON.stringify([typeof script === 'function' ? String(script) : script, arg]);
    if (!added.has(key)) added.set(key, add(script, arg));
    return must(added.get(key));
  };
}

/** The event of a Playwright page whose browser process died. */
interface Crashing {
  on(event: 'crash', cb: () => void): void;
}

/**
 * An error in a few lines: up to five above Playwright's call log, then its last three.
 * The log's end says what a click was stuck on. An `expect` names its cause above it.
 */
export function reasonOf(error: unknown): string {
  const text = stripVTControlCharacters(String(error instanceof Error ? error.message : error));
  const [head = '', ...log] = text.split(/^[ \t]*Call log:[ \t]*\r?$/m);
  const lines = (part: string) => part.split('\n').filter((line) => line.trim());
  const tail = lines(log.join('\n')).slice(-3);
  return [...lines(head).slice(0, 5), ...tail].map((line) => line.trim().slice(0, 300)).join('\n');
}

/** The one call of a Playwright page's mouse a shared run makes. */
interface Pointed {
  mouse: { move(x: number, y: number): Promise<void> };
}

/** One of the runs that share a crawl's shots: `index` of `of`, from 1. */
export interface Slice {
  index: number;
  of: number;
}

/** The slice `VISUAL_CRAWL_SLICE` names ("2/3"); unset or empty is the whole run. Anything else is refused. */
export function sliceOf(text: string | undefined): Slice | undefined {
  if (!text) return undefined;
  const match = /^([1-9])\/([1-9])$/.exec(text);
  const index = Number(match?.[1]);
  const of = Number(match?.[2]);
  // No match leaves both NaN, which no comparison holds for.
  if (!(index <= of)) throw new Error(`VISUAL_CRAWL_SLICE is '${text}': give it as 1/2, 2/2 and so on`);
  return { index, of };
}

/** Whether a slice shoots a key: every key is in exactly one of the `of` slices. */
export function inSlice(key: string, slice: Slice | undefined): boolean {
  if (!slice) return true;
  return createHash('sha256').update(key).digest().readUInt32BE() % slice.of === slice.index - 1;
}

/** One crawl shared by the runs of one project: the file this run writes (`search`) or reads (`found`). */
export type Shared = { search: string } | { found: string };

/** The `Shared` that `VISUAL_CRAWL_SEARCH` or `VISUAL_CRAWL_FOUND` names. Unset or empty, the run crawls for itself. */
export function sharedOf(env: Readonly<Record<string, string | undefined>>): Shared | undefined {
  const { VISUAL_CRAWL_SEARCH: search, VISUAL_CRAWL_FOUND: found } = env;
  if (search && found) throw new Error('set VISUAL_CRAWL_SEARCH or VISUAL_CRAWL_FOUND, not both');
  if (search) return { search };
  return found ? { found } : undefined;
}

/** What a search leaves: the crawl's result and the answers its pages were given, for one project. */
type Searched = Crawl & { project: string; answers: Answer[] };

/** The search in `file`. It refuses a missing, empty or other project's one, so no screen goes unshot. */
function searchedIn(file: string, project: string): Searched {
  let read: Partial<Searched> | null;
  try {
    read = JSON.parse(readFileSync(file, 'utf8')) as Partial<Searched> | null;
  } catch (error) {
    throw new Error(`no search to shoot from at ${file}: ${reasonOf(error)}`, { cause: error });
  }
  if (read?.project !== project) {
    throw new Error(`the search at ${file} is for '${read?.project}', and this run is '${project}'`);
  }
  const { offered, skipped, capped, answers } = read;
  if (!offered?.length || !skipped || !capped || !answers) throw new Error(`the search at ${file} is not whole`);
  return read as Searched;
}

/**
 * Crawls, then shoots and checks every offered key of `slice`, in every theme.
 *
 * `suffix` follows a shot's name (`suffixOf`), `base` is the app's root. A search (`shared`) stops
 * after its crawl.
 */
export async function generate<P extends Page & { url(): string }>(
  page: P,
  origin: string,
  adapter: Adapter<P>,
  {
    worker,
    suffix,
    base = '.',
    checks = [],
    slice,
    shared,
  }: { worker: number; suffix: string; base?: string; checks?: readonly Check<P>[]; slice?: Slice; shared?: Shared },
): Promise<{
  offered: Offered[];
  failed: Record<string, string>;
  broken: Record<string, string>;
  /** replays the screens that failed the test, with a trace of each; does nothing when none did */
  retrace: (info: Traced, limit?: number) => Promise<void>;
}> {
  // Read before any page opens: a missing search fails at once.
  const searched = shared && 'found' in shared ? searchedIn(shared.found, suffix) : undefined;
  const pages = [page];
  while (adapter.another && pages.length < PAGES) pages.push(await adapter.another(page));
  // Her answers are not the app's fixture, so the check reads a visitor's alone, until the next load.
  const hers = new WeakSet<object>();
  const record = (p: P) => {
    registerOnce(p as unknown as Scripted);
    return recordAnswers(p as unknown as Parameters<typeof recordAnswers>[0], () => !hers.has(p));
  };
  const answered = pages.map(record);
  /** Pages whose browser process died: a call on one can hang for good, as `mouse.move` did. */
  const crashed = new WeakSet<object>();
  const deaths = new WeakMap<object, Promise<never>>();
  const listen = (p: P) => {
    const death = new Promise<never>((_, reject) => {
      (p as unknown as Crashing).on('crash', () => {
        crashed.add(p);
        reject(new Error('the page crashed'));
      });
    });
    // A page can crash with nothing running on it.
    death.catch(() => undefined);
    deaths.set(p, death);
  };
  /** `work` on `p`, given up once `p` crashes: WebKit never ends a mouse or key call a crash cuts off. */
  const alive = <T>(p: P, work: Promise<T>): Promise<T> => Promise.race([work, must(deaths.get(p))]);
  pages.forEach(listen);
  const prepare = (p: Page, theme: (typeof adapter.themes)[number]) => {
    hers.delete(p);
    return adapter.prepare(p as P, theme);
  };
  for (const p of pages) for (const c of checks) c.watch?.(p);
  const owner: Owner | undefined = adapter.owner && {
    switch: (p) => {
      hers.add(p);
      return must(adapter.owner).switch(p as P);
    },
    settled: (p) => must(adapter.owner).settled(p as P),
    paths: adapter.owner.paths,
  };
  const found =
    searched ??
    (await crawl(page, origin, {
      owner,
      prepare: (p) => prepare(p, must(adapter.themes[0])),
      ready: (p) => adapter.ready(p as P),
      saved: adapter.saved,
      everyPage: adapter.everyPage,
      more: pages.slice(1),
    }));
  /** What the crawl's pages and the shots' were answered, the search's included. */
  const answersNow = async () => merged([searched?.answers ?? [], ...(await Promise.all(answered.map((a) => a())))]);
  if (shared && 'search' in shared) {
    const left: Searched = { project: suffix, ...found, answers: await answersNow() };
    mkdirSync(path.dirname(shared.search), { recursive: true });
    writeFileSync(shared.search, JSON.stringify(left));
    console.log(`search: ${found.offered.length} screen(s) found`);
    return { offered: found.offered, failed: {}, broken: {}, retrace: () => Promise.resolve(undefined) };
  }
  // An excused screen is left to compare.ts, so it is not replayed for not opening.
  const skip = excused(base);
  const failed: Record<string, string> = {};
  const broken: Record<string, string> = {};
  const share = found.offered.filter((o) => inSlice(o.key, slice));
  // The total is exact only now, with every page found (ci#435).
  const total = share.length * adapter.themes.length;
  let count = 0;
  // Two projects in one job each count from 1, so the line names its own.
  const project = suffix.replace(/^-|-[a-z0-9]+\.png$/g, '');
  const shots = adapter.themes.flatMap((theme) => share.map((o) => ({ theme, o })));
  // Written in the shots' order, whichever page ends first: a later reader keeps the last of a key.
  const write = inOrder();
  const failures: Failure<(typeof shots)[number]>[] = [];
  const strayed = () => adapter.strays?.(page) ?? [];
  /** What the app's fixture has caught since it had `before` entries, as a finding. */
  const straysSince = (before: number) =>
    strayed()
      .slice(before)
      .map((s) => `strayed: ${s}`)
      .join('\n');
  /** Loads the screen afresh and clicks through to it. */
  const open = async (on: P, theme: (typeof adapter.themes)[number], o: Offered) => {
    // A reload keeps the last click's pointer, which differs by slice and page: hover from the corner.
    if (slice || searched || pages.length > 1) await (on as unknown as Pointed).mouse.move(0, 0);
    const seams: Seams = {
      prepare: (p) => prepare(p, theme),
      // Each click waits for the page to be ready, as the crawl's did: a control can be inert before.
      ready: (p) => adapter.ready(p as P),
      saved: adapter.saved,
      owner,
    };
    await replay(on, origin, o.path, { steps: o.steps, seams, saved: o.saved === true });
    await adapter.ready(on);
  };
  const checkShot = (on: P, name: string, theme: string) =>
    check(on, name, checks, theme === adapter.themes[0], theme === adapter.themes.at(-1));
  /** The page standing in for one that crashed, by the crashed run's first page. */
  const standIns = new Map<P, P>();
  /** The page `slot`'s shots use: a new one once the last has crashed. */
  const pageFor = async (slot: P): Promise<P> => {
    const on = standIns.get(slot) ?? slot;
    if (!crashed.has(on)) return on;
    if (!adapter.another) throw new Error('the page crashed, and the app offers no other');
    const next = await adapter.another(page);
    answered.push(record(next));
    listen(next);
    for (const c of checks) c.watch?.(next);
    standIns.set(slot, next);
    return next;
  };
  /** Shoots and checks one screen on `on`; returns what writes its result, so a crash can drop it. */
  const take = async (on: P, shot: (typeof shots)[number]): Promise<() => void> => {
    const { theme, o } = shot;
    const name = shotName(o.key, theme);
    const since = Date.now();
    // Other pages add to the same list, so a neighbour may be replayed too. The replays tell.
    const before = strayed().length;
    const fail = (found: string) => {
      if (found) failures.push({ name, key: o.key, found, shot });
    };
    try {
      await open(on, theme, o);
      await adapter.shoot(on, name);
    } catch (error) {
      const why = reasonOf(error);
      // A crashed page's attempt is shot again, so it says nothing of the screen.
      if (!crashed.has(on)) console.log(`${name}: did not open: ${why}`);
      const astray = straysSince(before);
      return () => {
        failed[o.key] = why;
        fail([skip.has(o.key) ? '' : `not shot: ${why}`, astray].filter(Boolean).join('\n'));
      };
    }
    const taken = pngsSince(base, adapter.shots ?? SHOTS, since);
    const line = {
      name,
      path: o.path,
      open: o.open,
      // With other pages shooting, a newer picture not named for this shot is theirs.
      pngs: pages.length > 1 ? taken.filter((png) => isOwn(png, name, suffix)) : ownPngs(taken, name, suffix),
      generated: true,
      ...(await partsNow(on)),
    };
    // Last, as a check may move the page: the next shot loads its own.
    const wrong = await checkShot(on, name, theme);
    const astray = straysSince(before);
    return () => {
      writeLine(base, worker, line);
      if (wrong) broken[name] = wrong;
      fail([wrong, astray].filter(Boolean).join('\n'));
    };
  };
  /** Shoots one screen. Once more on a new page: a browser process that dies under a run is not its failure. */
  const shootOne = async (slot: P, i: number, shot: (typeof shots)[number]) => {
    const { o, theme } = shot;
    const name = shotName(o.key, theme);
    for (let tries = 1; ; tries++) {
      let on: P | undefined;
      try {
        on = await pageFor(slot);
        const done = await alive(on, take(on, shot));
        if (!crashed.has(on)) return write(i, done);
      } catch (error) {
        // No page to use: fail the screen rather than call a crashed one.
        if (!on) return write(i, () => void (failed[o.key] = String(error).slice(0, 300)));
        if (!crashed.has(on)) throw error;
      }
      console.log(`${name}: the page crashed${tries === 1 ? ', shooting it again on a new one' : ' again'}`);
      if (tries === 2) return write(i, () => void (failed[o.key] = 'the page crashed twice'));
    }
  };
  await onPages(pages, [...shots.entries()], async (slot, [i, shot]) => {
    console.log(`shot ${++count} of ${total}${project && ` (${project})`}`);
    await shootOne(slot, i, shot);
  });
  mkdirSync(path.join(base, SIDE), { recursive: true });
  writeFileSync(path.join(base, SIDE, `answers-${worker}.json`), JSON.stringify({ answers: await answersNow() }));
  writeFileSync(
    path.join(base, SIDE, `offered-${worker}.json`),
    JSON.stringify({
      // Which project offered these: compare.ts asks each to shoot its own.
      project: suffix,
      // Whether the app described its owner: the crawl then offered her screens.
      owner: owner !== undefined,
      offered: found.offered,
      skipped: found.skipped,
      capped: found.capped,
      looked: found.looked,
      failed,
    }),
  );
  const replayed = async ({ name, shot: { theme, o } }: Failure<(typeof shots)[number]>, page: P) => {
    const before = strayed().length;
    await open(page, theme, o);
    // The shot settles animations. This takes the picture without writing over the shot's file.
    await (page as unknown as Recorded).screenshot({ animations: 'disabled', caret: 'hide' });
    // Under its own name: a check that passes removes its files (the lint's), and the failure's stay.
    const wrong = (await checkShot(page, `${name}-replay`, theme)).replaceAll(`${name}-replay`, name);
    return [wrong, straysSince(before)].filter(Boolean).join('\n');
  };
  const again = (failure: Failure<(typeof shots)[number]>, on: P) => alive(on, replayed(failure, on));
  const retrace = async (info: Traced, limit = REPLAY_LIMIT_MS) =>
    retraceAll(async () => (await pageFor(must(pages[0]))) as P & Recorded, failures, again, info, limit);
  return { offered: found.offered, failed, broken, retrace };
}
