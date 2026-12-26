// Generated shots (ci#317): a shot of everything the crawl finds, in each project and theme.
// Synced into each app and run by `coverage.spec.ts`. Each key loads fresh, is clicked open, then shot
// and checked (ci#400).
//
// - A shot that can't be taken goes to `offered-<worker>.json` (`failed`), so a not-shot exception
//   can stand (compare.ts). Check findings are returned, so every shot is written first.
// - Each run crawls the whole app. `VISUAL_CRAWL_SLICE` ("1/2") divides only the shots and checks,
//   by key alone.

import { createHash } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { crawl, onPages, replay } from './crawl.ts';
import { shotName } from './keys.ts';
import type { Owner } from './owner.ts';
import type { Offered, Page } from './crawl.ts';
import { SIDE, SHOTS, isOwn, ownPngs, partsNow, pngsSince, writeLine } from './record.ts';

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
export const PAGES = 3;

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

/** The failure for what the checks found: each shot by name, then what is wrong on it. */
export function describeBroken(broken: Readonly<Record<string, string>>): string {
  const names = Object.keys(broken);
  return `${names.length} generated shot(s) broke a rule:\n\n${names.map((n) => `${n}\n${broken[n]}`).join('\n\n')}`;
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
    return added.get(key)!;
  };
}

/** The one call of a Playwright page's mouse a shared run makes. */
export interface Pointed {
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

/**
 * Crawls, then shoots and checks every offered key of `slice`, in every theme.
 *
 * `suffix` follows a shot's name (`suffixOf`), `base` is the app's root and `slice` this run's share.
 */
export async function generate<P extends Page & { url(): string }>(
  page: P,
  origin: string,
  adapter: Adapter<P>,
  worker: number,
  suffix: string,
  base = '.',
  checks: readonly Check<P>[] = [],
  slice?: Slice,
): Promise<{ offered: Offered[]; failed: Record<string, string>; broken: Record<string, string> }> {
  const pages = [page];
  while (adapter.another && pages.length < PAGES) pages.push(await adapter.another(page));
  // Her answers are not the app's fixture, so the check reads a visitor's alone, until the next load.
  const hers = new WeakSet<object>();
  const answered = pages.map((p) => {
    registerOnce(p as unknown as Scripted);
    return recordAnswers(p as unknown as Parameters<typeof recordAnswers>[0], () => !hers.has(p));
  });
  const prepare = (p: Page, theme: (typeof adapter.themes)[number]) => {
    hers.delete(p);
    return adapter.prepare(p as P, theme);
  };
  for (const p of pages) for (const c of checks) c.watch?.(p);
  const owner: Owner | undefined = adapter.owner && {
    switch: (p) => {
      hers.add(p);
      return adapter.owner!.switch(p as P);
    },
    settled: (p) => adapter.owner!.settled(p as P),
    paths: adapter.owner.paths,
  };
  const found = await crawl(page, origin, {
    owner,
    prepare: (p) => prepare(p, adapter.themes[0]),
    ready: (p) => adapter.ready(p as P),
    saved: adapter.saved,
    everyPage: adapter.everyPage,
    more: pages.slice(1),
  });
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
  await onPages(pages, [...shots.entries()], async (on, [i, { theme, o }]) => {
    console.log(`shot ${++count} of ${total}${project && ` (${project})`}`);
    const name = shotName(o.key, theme);
    const since = Date.now();
    try {
      // A reload keeps the last click's pointer, which differs by slice and page: hover from the corner.
      if (slice || pages.length > 1) await (on as unknown as Pointed).mouse.move(0, 0);
      await replay(
        on,
        origin,
        o.path,
        o.steps,
        {
          prepare: (p) => prepare(p, theme),
          // Each click waits for the page to be ready, as the crawl's did: a control can be inert before.
          ready: (p) => adapter.ready(p as P),
          saved: adapter.saved,
          owner,
        },
        o.saved === true,
      );
      await adapter.ready(on);
      await adapter.shoot(on, name);
    } catch (error) {
      const why = String(error instanceof Error ? error.message : error).slice(0, 300);
      write(i, () => void (failed[o.key] = why));
      return;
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
    const wrong = await check(on, name, checks, theme === adapter.themes[0], theme === adapter.themes.at(-1));
    write(i, () => {
      writeLine(base, worker, line);
      if (wrong) broken[name] = wrong;
    });
  });
  mkdirSync(path.join(base, SIDE), { recursive: true });
  writeFileSync(
    path.join(base, SIDE, `answers-${worker}.json`),
    JSON.stringify({ answers: merged(await Promise.all(answered.map((a) => a()))) }),
  );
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
      failed,
    }),
  );
  return { offered: found.offered, failed, broken };
}
