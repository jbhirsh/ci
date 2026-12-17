// Generated shots (ci#317, step 2): a shot of everything the crawl finds, so
// nobody writes a scenario for a new page or sheet. Synced into each app; run
// by the one spec `coverage.spec.ts`, in every visual project (phone and
// desktop), so a generated shot has the name and the folder visual review
// already pairs the app's other shots by.
//
// For each offered key and each theme the app has: the app's own `prepare`
// (its stubs, the theme), a fresh load of the key's path, the clicks that
// opened it, the app's own `ready` (settled), and the app's own `shoot`. A shot
// that cannot be taken is not a test failure: it is written to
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
import type { Offered, Page } from './crawl.ts';
import { SIDE, SHOTS, pngsSince, writeLine } from './record.ts';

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
}

/** The shot's name for a key and a theme: lower case words joined by dashes, no address in it. */
export function shotName(key: string, theme: string): string {
  const words = key
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '');
  return `route-${words || 'home'}-${theme}`;
}

/**
 * Crawls, then shoots every offered key in every theme.
 *
 * @param page the test's page
 * @param origin the app's origin
 * @param adapter the app's helpers
 * @param worker the test's parallel index, for the sidecar file
 * @param base the app's root
 */
export async function generate<P extends Page & { url(): string }>(
  page: P,
  origin: string,
  adapter: Adapter<P>,
  worker: number,
  base = '.',
): Promise<{ offered: Offered[]; failed: Record<string, string> }> {
  const found = await crawl(page, origin, {
    prepare: (p) => adapter.prepare(p as P, adapter.themes[0]),
    ready: (p) => adapter.ready(p as P),
  });
  const failed: Record<string, string> = {};
  for (const theme of adapter.themes) {
    for (const o of found.offered) {
      const name = shotName(o.key, theme);
      const since = Date.now();
      try {
        await replay(page, origin, o.path, o.steps, {
          prepare: (p) => adapter.prepare(p as P, theme),
        });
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
        pngs: pngsSince(base, adapter.shots ?? SHOTS, since),
        generated: true,
      });
    }
  }
  mkdirSync(path.join(base, SIDE), { recursive: true });
  writeFileSync(
    path.join(base, SIDE, `offered-${worker}.json`),
    JSON.stringify({
      offered: found.offered,
      skipped: found.skipped,
      capped: found.capped,
      failed,
    }),
  );
  return { offered: found.offered, failed };
}
