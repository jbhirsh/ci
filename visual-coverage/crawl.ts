// The crawl (ci#317, step 2): what a web app offers, found in the browser.
// Synced into each app next to the coverage spec, so it runs in the app's own
// Playwright run, WebKit, against the same stubbed API as the visual shots; it
// imports only types from Playwright and its own folder's files.
//
// Two passes:
//   1. Paths. From `/`, follow every same-origin `a[href]` (query and hash
//      dropped), loading each page once, up to MAX_PAGES. `inferPatterns`
//      folds the paths into route patterns, and the first path of each
//      pattern is its representative.
//   2. Pop-ups. On each representative, every control with `aria-haspopup`,
//      `aria-expanded` or `aria-controls` is activated on a freshly loaded
//      page. What opens (a `dialog`, `alertdialog`, `menu` or `listbox` that
//      was not open before) is recorded by role and accessible name, and its
//      own controls are activated the same way, up to DEPTH levels. Each probe
//      starts from a fresh load of the page, so no state carries over, and the
//      path of clicks that reached a pop-up is kept as `via` for the report
//      and for the generated shot to replay (generate.ts).
//
// Safety: a control named Delete, Remove, Sign out, Discard, Reset or Clear
// (UNSAFE), or inside an `alertdialog`, is never activated: it is listed as
// `skipped`, for the report to name. A control that opens nothing is not an
// error; only a pop-up is recorded.
//
// No timer: a click waits for a pop-up to appear (a condition wait whose own
// limit, OPEN_LIMIT_MS, only decides "this opens nothing") and a page is
// ready on the load state.

import { keyOf } from './keys.ts';
import type { Open } from './keys.ts';
import { inferPatterns, patternOf } from './patterns.ts';

/**
 * The part of Playwright's `Page` the crawl uses, so this file type-checks in
 * ci (which has `playwright`) and in an app (which has `@playwright/test`)
 * alike, and a test can hand it a real page from either.
 */
export interface Page {
  goto(
    url: string,
    options?: { waitUntil?: 'load' },
  ): Promise<{ headers(): Record<string, string> } | null>;
  evaluate(expression: string): Promise<unknown>;
  locator(selector: string): Locator;
  waitForFunction(
    expression: string,
    arg: undefined,
    options: { timeout: number },
  ): Promise<unknown>;
}
interface Locator {
  locator(selector: string): Locator;
  nth(n: number): Locator;
  last(): Locator;
  click(options?: { timeout: number }): Promise<void>;
}

export const MAX_PAGES = 120;
export const MAX_TRIGGERS = 60;
/** How many controls that look alike are probed. */
export const PER_LOOK = 2;
export const DEPTH = 2;
/** How long a click waits for a pop-up before the control counts as opening none: a limit, never the success path. */
export const OPEN_LIMIT_MS = 1500;
/** How long a click waits for its control to be ready: a limit, never the success path. */
export const CLICK_LIMIT_MS = 3000;
/** A link to a file, not a page. */
const FILE = /\.(pdf|png|jpe?g|gif|webp|avif|svg|ico|zip|json|xml|txt|webmanifest|mp4|webm|mp3)$/i;
export const UNSAFE = /\b(delete|remove|sign out|log out|discard|reset|clear|erase)\b/i;

const TRIGGERS = '[aria-haspopup]:not([aria-haspopup="false"]), [aria-expanded], [aria-controls]';
const POPUPS = '[role="dialog"], [role="alertdialog"], [role="menu"], [role="listbox"]';

/** Where a trigger is looked for: the whole page, or the innermost open pop-up. */
export type Scope = 'body' | 'popup';

/** One step of a click path: the nth trigger of the page, or of the pop-up opened by the step before. */
export interface Step {
  /** where the trigger lives: the page, or the pop-up opened by the step before */
  scope: Scope;
  /** the trigger's index among `TRIGGERS` inside the scope */
  nth: number;
  /** the trigger's name, for the report */
  name: string;
}

export interface Offered {
  key: string;
  route: string;
  /** the concrete path the route's representative lives at */
  path: string;
  open: Open[];
  /** how it was reached: the clicks, from a fresh load of `path` */
  steps: Step[];
}

export interface Crawl {
  offered: Offered[];
  /** controls that were never activated, with why */
  skipped: string[];
  /** pages not loaded because MAX_PAGES was reached, or triggers cut at MAX_TRIGGERS */
  capped: string[];
}

export interface Seams {
  /** called before every page load (an owner session, test overrides) */
  prepare?: (page: Page) => Promise<void>;
  /** called after every load: the app's own "the page is ready", never a timer */
  ready?: (page: Page) => Promise<void>;
}

// What runs in the page is text, not a function: Stryker instruments a
// function's source, which the page cannot run (stryker.config.json).

/** Every link's address. */
const LINKS = `[...document.querySelectorAll('a[href]')].map((a) => a.href)`;

/** The visible pop-ups, each as its role and name. */
const OPEN_NOW = `[...document.querySelectorAll(${JSON.stringify(POPUPS)})]
  .filter((el) => {
    const r = el.getBoundingClientRect();
    const style = getComputedStyle(el);
    return r.width > 0 && r.height > 0 && style.visibility !== 'hidden' && style.display !== 'none';
  })
  .map((el) => {
    const labelled = el.getAttribute('aria-labelledby');
    const byId = labelled
      ? labelled.split(/\\s+/).map((id) => document.getElementById(id)?.textContent ?? '').join(' ')
      : '';
    const name = el.getAttribute('aria-label') || byId || el.querySelector('h1, h2, h3')?.textContent || '';
    return { role: el.getAttribute('role') ?? '', name: name.replace(/\\s+/g, ' ').trim() };
  })`;

/** The visible triggers under the page body or the topmost pop-up. */
const triggersExpression = (scope: Scope): string => `(() => {
  const popups = [...document.querySelectorAll(${JSON.stringify(POPUPS)})];
  const root = ${scope === 'body' ? 'document.body' : 'popups[popups.length - 1]'};
  return [...root.querySelectorAll(${JSON.stringify(TRIGGERS)})]
    .filter((el) => {
      const r = el.getBoundingClientRect();
      return r.width > 0 && r.height > 0;
    })
    .map((el) => ({
      name: (el.getAttribute('aria-label') || el.textContent || '').replace(/\\s+/g, ' ').trim().slice(0, 80),
      inAlert: el.closest('[role="alertdialog"]') !== null,
      sig: [el.tagName, el.getAttribute('role'), el.getAttribute('aria-haspopup'), el.className].join('|'),
    }));
})()`;

/** The same-origin paths linked from the loaded page, query and hash dropped. */
async function linksOf(page: Page, origin: string): Promise<string[]> {
  const hrefs = (await page.evaluate(LINKS)) as string[];
  const out: string[] = [];
  for (const h of hrefs) {
    const u = new URL(h, origin);
    if (u.origin === origin && !FILE.test(u.pathname)) out.push(u.pathname);
  }
  return out;
}

/** What is open now, as `role:name` for each visible pop-up. */
export async function openNow(page: Page): Promise<Open[]> {
  return (await page.evaluate(OPEN_NOW)) as Open[];
}

/** The visible triggers inside `scope`: each one's name, and whether it sits in an alert dialog. */
async function triggersOf(
  page: Page,
  scope: Scope,
): Promise<{ name: string; inAlert: boolean; sig: string }[]> {
  return (await page.evaluate(triggersExpression(scope))) as {
    name: string;
    inAlert: boolean;
    sig: string;
  }[];
}

/** The nth visible trigger inside `scope`, in the order `triggersOf` lists them. */
function triggerLocator(page: Page, scope: Scope, nth: number): Locator {
  const root = scope === 'body' ? page.locator('body') : page.locator(POPUPS).last();
  return root.locator(TRIGGERS).locator('visible=true').nth(nth);
}

async function load(page: Page, origin: string, path: string, seams: Seams): Promise<void> {
  await seams.prepare?.(page);
  const response = await page.goto(new URL(path, origin).href, { waitUntil: 'load' });
  // A download (no response), or anything that is not a page: never taken for one.
  if (!response) throw new Error('a download');
  if (!/html/i.test(response.headers()['content-type'] ?? 'text/html'))
    throw new Error('not a page');
  if (response.headers()['content-disposition']?.startsWith('attachment'))
    throw new Error('a download');
  await seams.ready?.(page);
}

/** Replays a click path on a freshly loaded page. */
export async function replay(
  page: Page,
  origin: string,
  path: string,
  steps: Step[],
  seams: Seams,
): Promise<void> {
  await load(page, origin, path, seams);
  for (const step of steps)
    await triggerLocator(page, step.scope, step.nth).click({ timeout: CLICK_LIMIT_MS });
}

/**
 * The crawl of one app, from `origin`.
 *
 * @param page a fresh page of the app's own test context
 * @param origin the app's origin
 * @param seams what the app needs before each load
 */
export async function crawl(page: Page, origin: string, seams: Seams = {}): Promise<Crawl> {
  const skipped: string[] = [];
  const capped: string[] = [];
  const seen = new Set<string>();
  const queue = ['/'];
  while (queue.length > 0) {
    const path = queue.shift()!;
    if (seen.has(path)) continue;
    if (seen.size >= MAX_PAGES) {
      capped.push(
        `pages: stopped at ${MAX_PAGES}, ${path} and ${queue.length} more were not loaded`,
      );
      break;
    }
    seen.add(path);
    try {
      await load(page, origin, path, seams);
    } catch (error) {
      // A link to a download, or a page that will not load: noted, and the crawl goes on.
      const why = String(error instanceof Error ? error.message : error).split('\n')[0];
      skipped.push(`${path}: ${/Download is starting/.test(why) ? 'a download' : why}`);
      seen.delete(path);
      continue;
    }
    queue.push(...(await linksOf(page, origin)));
  }
  const patterns = inferPatterns([...seen]);
  const offered: Offered[] = [];
  const known = new Set<string>();
  const add = (o: Offered) => {
    if (known.has(o.key)) return false;
    known.add(o.key);
    offered.push(o);
    return true;
  };
  for (const route of patterns) {
    const path = [...seen].find((p) => patternOf(p, patterns) === route) ?? route;
    add({ key: keyOf(route), route, path, open: [], steps: [] });
    await probe(
      page,
      origin,
      { route, path, open: [], steps: [], scope: 'body', depth: 0 },
      seams,
      { skipped, capped, add },
    );
  }
  return { offered, skipped, capped };
}

interface Frame {
  route: string;
  path: string;
  open: Open[];
  steps: Step[];
  scope: Scope;
  depth: number;
}

async function probe(
  page: Page,
  origin: string,
  at: Frame,
  seams: Seams,
  sink: { skipped: string[]; capped: string[]; add: (o: Offered) => boolean },
): Promise<void> {
  if (at.depth >= DEPTH) return;
  await replay(page, origin, at.path, at.steps, seams);
  const all = await triggersOf(page, at.scope);
  const names = all.map((t) => t.name).join('|');
  const probed = new Map<string, number>();
  let looked = 0;
  for (const [nth, t] of all.entries()) {
    if (t.inAlert || UNSAFE.test(t.name)) {
      sink.skipped.push(
        `${at.route}: "${t.name}" (${t.inAlert ? 'inside an alert dialog' : 'a destructive name'})`,
      );
      continue;
    }
    // Controls that look alike (a row's buttons) are probed twice, not once a row.
    const same = probed.get(t.sig) ?? 0;
    probed.set(t.sig, same + 1);
    if (same >= PER_LOOK) continue;
    if (looked >= MAX_TRIGGERS) {
      sink.capped.push(`${at.route}: stopped after ${MAX_TRIGGERS} controls`);
      break;
    }
    looked += 1;
    const before = await openNow(page);
    try {
      await triggerLocator(page, at.scope, nth).click({ timeout: CLICK_LIMIT_MS });
    } catch {
      // Covered, off screen or not clickable: noted, and the page is put back as it was.
      sink.skipped.push(`${at.route}: "${t.name}" (could not be clicked)`);
      await replay(page, origin, at.path, at.steps, seams);
      continue;
    }
    let opened = true;
    try {
      await page.waitForFunction(
        `document.querySelectorAll(${JSON.stringify(POPUPS)}).length > ${before.length}`,
        undefined,
        { timeout: OPEN_LIMIT_MS },
      );
    } catch {
      opened = false;
    }
    if (!opened) {
      // A control that opens nothing may still have changed the page (a toggle, a link): start again if it did.
      const now = await triggersOf(page, at.scope);
      if (now.map((n) => n.name).join('|') !== names)
        await replay(page, origin, at.path, at.steps, seams);
      continue;
    }
    const now = await openNow(page);
    const fresh = now.filter((o) => !before.some((b) => b.role === o.role && b.name === o.name));
    const open = [...at.open, ...fresh];
    const steps = [...at.steps, { scope: at.scope, nth, name: t.name }];
    if (sink.add({ key: keyOf(at.route, open), route: at.route, path: at.path, open, steps })) {
      await probe(
        page,
        origin,
        { ...at, open, steps, scope: 'popup', depth: at.depth + 1 },
        seams,
        sink,
      );
    }
    // What is open now is not the page we were probing: back to it.
    await replay(page, origin, at.path, at.steps, seams);
  }
}
