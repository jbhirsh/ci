// Generated shots (ci#317, step 2): a shot of everything the crawl finds, so
// nobody writes a scenario for a new page or sheet. Synced into each app; run
// by the one spec `coverage.spec.ts`, in every visual project (phone and
// desktop), so a generated shot has the name and the folder visual review
// already pairs the app's other shots by.
//
// For each offered key and each theme the app has: the app's own `prepare`
// (its stubs, the theme), a fresh load of the key's path (with the app's
// `saved` data in storage for a key only that reaches, crawl.ts's pass 3),
// the clicks that opened it, the app's own `ready` (settled), and the app's
// own `shoot`. A shot that cannot be taken is not a test failure: it is written to
// `visual-shots/coverage/offered-<worker>.json` (`failed`) with the error, which is what lets a
// not-shot exception stand (compare.ts), and the check then fails an offered
// key with neither a shot nor an accepted exception.
//
// Each shot is then checked, as a handwritten one is after its test (ci#400): the spec template gives
// the checks (axe, the keyboard walk, motion), which the app holds beside its own visual spec. What
// they find is returned, not thrown, so every shot is taken and written first; the spec fails on it.
//
// A large app's run can be shared between machines (`VISUAL_CRAWL_SLICE`, "1/2" and "2/2"): every
// run crawls the whole app and lists all it offers, and each shoots and checks only its own keys.
// A key's run comes from the key alone, so two crawls that find things in another order still agree.
//
// What the crawl found is written to `visual-shots/coverage/offered.json` for
// the check to read, with the keys' routes, how each was reached, and what
// the crawl skipped or cut short.

import { createHash } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { crawl, replay } from './crawl.ts';
import { shotName } from './keys.ts';
import type { Offered, Page } from './crawl.ts';
import { SIDE, SHOTS, ownPngs, partsNow, pngsSince, writeLine } from './record.ts';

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
 * Records every GraphQL answer the page gets (the app's stubs, in the visual
 * run): the operation as sent and its `data`, for fixture.ts's check.
 */
export function recordAnswers(page: { on(event: 'response', cb: (r: Response) => void): void }) {
  const pending: Promise<Answer | undefined>[] = [];
  page.on('response', (response) => {
    if (response.request().method() !== 'POST') return;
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

/** What an app gives the generator: its own helpers, which know its stubs, themes and screenshot settings. */
export interface Adapter<P extends Page> {
  /** the folder the app's screenshots are written to (default `visual-shots`) */
  shots?: string;
  themes: readonly string[];
  /** stubs and the theme, before a load (called with the owner session when `owner` is true) */
  prepare(page: P, theme: string): Promise<void>;
  /** the page is settled for a shot */
  ready(page: P): Promise<void>;
  /** takes the shot: the app's own helper, writing the file named for `name` */
  shoot(page: P, name: string): Promise<void>;
  /**
   * What a device that has used the app keeps in localStorage (key to value,
   * as the app writes them), for the crawl to probe each page with as well
   * (crawl.ts, pass 3): a pop-up that only saved data opens is then shot too.
   * Absent, every page is crawled and shot as a first visit.
   */
  saved?: Readonly<Record<string, string>>;
  /** look at every page of every route for what it opens (crawl.ts `everyPage`), not at a sample */
  everyPage?: boolean;
}

/** One check of a generated shot's page. */
export interface Check<P extends Page> {
  /** once per theme (its colours differ); without, once a state, on the first theme's page */
  everyTheme?: boolean;
  /** what is wrong with the page as it was shot, as the text to show; empty when nothing is */
  find(page: P): Promise<string>;
}

/** The failure for what the checks found: each shot by name, then what is wrong on it. */
export function describeBroken(broken: Readonly<Record<string, string>>): string {
  const names = Object.keys(broken);
  return `${names.length} generated shot(s) broke a rule:\n\n${names.map((n) => `${n}\n${broken[n]}`).join('\n\n')}`;
}

/** Runs the checks a shot takes; a check that cannot run counts as broken, never as clean. */
async function check<P extends Page>(page: P, checks: readonly Check<P>[], firstTheme: boolean): Promise<string> {
  const found: string[] = [];
  for (const c of checks) {
    if (!firstTheme && !c.everyTheme) continue;
    try {
      found.push(await c.find(page));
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
 * Runs a check that turns reduced motion on (motion-check.ts), then puts the page's setting back: it
 * stays on the page, so the next shot would be taken with it. Put back as read, never as `null`,
 * which would drop what the project's own `use.reducedMotion` asks for.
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
 * Registers each distinct init script on the page once. The app's `prepare` runs before every load, on the
 * one page the whole run uses, and a page keeps every script it was given: each load then ran all of them
 * again, and each call sent them all to the browser again, so a long crawl got slower with every load it
 * made. A script is the same one when its source and argument are, so it runs where it was first added:
 * a `prepare` that goes back to an earlier argument does not move that script to the end again.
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
 * Crawls, then shoots every offered key (of the slice's, when given one) in every theme, and checks each shot's page.
 *
 * @param page the test's page
 * @param origin the app's origin
 * @param adapter the app's helpers
 * @param worker the test's parallel index, for the sidecar file
 * @param suffix what the project and platform add after a shot's name in its file (`suffixOf`)
 * @param base the app's root
 * @param checks what each shot's page is held to
 * @param slice which of the keys this run shoots, when other runs shoot the rest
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
  registerOnce(page as unknown as Scripted);
  const answered = recordAnswers(page as unknown as Parameters<typeof recordAnswers>[0]);
  const found = await crawl(page, origin, {
    prepare: (p) => adapter.prepare(p as P, adapter.themes[0]),
    ready: (p) => adapter.ready(p as P),
    saved: adapter.saved,
    everyPage: adapter.everyPage,
  });
  const failed: Record<string, string> = {};
  const broken: Record<string, string> = {};
  for (const theme of adapter.themes) {
    for (const o of found.offered.filter((o) => inSlice(o.key, slice))) {
      const name = shotName(o.key, theme);
      const since = Date.now();
      try {
        // A reload leaves the pointer where the shot before clicked, and which shot that was depends on
        // the slice: from the corner, a shot's hover is from its own clicks alone.
        if (slice) await (page as unknown as Pointed).mouse.move(0, 0);
        await replay(
          page,
          origin,
          o.path,
          o.steps,
          {
            prepare: (p) => adapter.prepare(p as P, theme),
            // Each click waits for the page to be ready, as the crawl's did: a control can be inert before.
            ready: (p) => adapter.ready(p as P),
            saved: adapter.saved,
          },
          o.saved === true,
        );
        await adapter.ready(page);
        await adapter.shoot(page, name);
      } catch (error) {
        failed[o.key] = String(error instanceof Error ? error.message : error).slice(0, 300);
        continue;
      }
      writeLine(base, worker, {
        name,
        path: o.path,
        open: o.open,
        pngs: ownPngs(pngsSince(base, adapter.shots ?? SHOTS, since), name, suffix),
        generated: true,
        ...(await partsNow(page)),
      });
      // Last, as a check may move the page: the next shot loads its own.
      const wrong = await check(page, checks, theme === adapter.themes[0]);
      if (wrong) broken[name] = wrong;
    }
  }
  mkdirSync(path.join(base, SIDE), { recursive: true });
  writeFileSync(path.join(base, SIDE, `answers-${worker}.json`), JSON.stringify({ answers: await answered() }));
  writeFileSync(
    path.join(base, SIDE, `offered-${worker}.json`),
    JSON.stringify({
      // Which project offered these: compare.ts asks each to shoot its own.
      project: suffix,
      offered: found.offered,
      skipped: found.skipped,
      capped: found.capped,
      failed,
    }),
  );
  return { offered: found.offered, failed, broken };
}
