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
// What the crawl found is written to `visual-shots/coverage/offered.json` for
// the check to read, with the keys' routes, how each was reached, and what
// the crawl skipped or cut short.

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

/**
 * Crawls, then shoots every offered key in every theme.
 *
 * @param page the test's page
 * @param origin the app's origin
 * @param adapter the app's helpers
 * @param worker the test's parallel index, for the sidecar file
 * @param suffix what the project and platform add after a shot's name in its file (`suffixOf`)
 * @param base the app's root
 */
export async function generate<P extends Page & { url(): string }>(
  page: P,
  origin: string,
  adapter: Adapter<P>,
  worker: number,
  suffix: string,
  base = '.',
): Promise<{ offered: Offered[]; failed: Record<string, string> }> {
  registerOnce(page as unknown as Scripted);
  const answered = recordAnswers(page as unknown as Parameters<typeof recordAnswers>[0]);
  const found = await crawl(page, origin, {
    prepare: (p) => adapter.prepare(p as P, adapter.themes[0]),
    ready: (p) => adapter.ready(p as P),
    saved: adapter.saved,
  });
  const failed: Record<string, string> = {};
  for (const theme of adapter.themes) {
    for (const o of found.offered) {
      const name = shotName(o.key, theme);
      const since = Date.now();
      try {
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
  return { offered: found.offered, failed };
}
