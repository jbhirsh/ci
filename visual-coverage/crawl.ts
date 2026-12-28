// The crawl (ci#317, step 2): what a web app offers, found in the browser. It is synced next to the
// coverage spec and runs in the app's Playwright run. It imports only types from Playwright and its own
// folder's files.
//
// No timer decides anything: what a click opened is read once the page has nothing left to do (settle.ts).

import { AS_OWNER, keyOf, pageName } from './keys.ts';
import type { Locator, Offered, Open, Page, Scope, Step } from './keys.ts';
export type { Offered, Page, Step } from './keys.ts';
import { MAX_PAGES_PER_ROUTE, panelPass, panelStep, viewPass } from './panels.ts';
import type { Core } from './panels.ts';
import { look, ownerPass, ownerSwitch, press, SWITCH } from './owner.ts';
import type { Lead, Owner } from './owner.ts';
import { inferPatterns, patternOf } from './patterns.ts';
import { CLICK_LIMIT_MS, beforeClick, click, rethrowHang, settle, watch } from './settle.ts';

const MAX_PAGES = 120;
const MAX_TRIGGERS = 60;
/** How many controls that look alike are probed. */
const PER_LOOK = 2;
/** Rounds of pages found inside panels, each looked at in turn, before the crawl stops following them. */
const PANEL_ROUNDS = 3;
const DEPTH = 2;
/** A link to a file, not a page. */
const FILE = /\.(pdf|png|jpe?g|gif|webp|avif|svg|ico|zip|json|xml|txt|webmanifest|mp4|webm|mp3)$/i;
/**
 * Destructive names and `alertdialog` controls are never activated; they're listed as `skipped`. A
 * control opening nothing isn't an error.
 */
const UNSAFE = /\b(delete|remove|sign out|log out|discard|reset|clear|erase)\b/i;

const TRIGGERS = '[aria-haspopup]:not([aria-haspopup="false"]), [aria-expanded], [aria-controls]';
const POPUPS = '[role="dialog"], [role="alertdialog"], [role="menu"], [role="listbox"]';
/**
 * A box whose list is open: what its `aria-controls` names is a pop-up too. An expanded combobox's
 * list counts whatever its role: suggestions holding buttons are a `group`.
 */
const EXPANDED_BOX = '[role="combobox"][aria-expanded="true"][aria-controls]';

/**
 * Pass 1 follows same-origin links from `/`, query and hash dropped, up to MAX_PAGES.
 * `inferPatterns` folds paths into route patterns, represented by their first path.
 */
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
  /**
   * localStorage entries a used device keeps; pages are probed again with them (pass 3). Other
   * loads start without these keys. State the app derives from them isn't undone, so list those
   * keys too.
   */
  saved?: Readonly<Record<string, string>>;
  /** pass 4, the panels, tabs and flows (panels.ts): on unless false, which only a test of another pass sets */
  panels?: boolean;
  /**
   * every loaded page of every route, each shot itself, not MAX_PAGES_PER_ROUTE of routes with a panel. For an
   * app whose pages differ; the run is longer, with more shots.
   */
  everyPage?: boolean;
  /** how a page becomes the owner's (owner.ts): her screens are offered too, keyed `as:owner` */
  owner?: Owner;
  /** more pages, each in its own context and stubbed as the first: routes are probed on all at once */
  more?: readonly Page[];
}

/**
 * Runs `task` on every item, one at a time on each page, and returns the results in the items' order.
 * Once one throws, no page takes another item, and its error is thrown when those in hand have ended.
 */
export async function onPages<P, T, R>(
  pages: readonly P[],
  items: readonly T[],
  task: (page: P, item: T) => Promise<R>,
): Promise<R[]> {
  const out: R[] = [];
  let next = 0;
  // Boxed, as `undefined` can be thrown too.
  let failure: { error: unknown } | undefined;
  await Promise.all(
    pages.map(async (page) => {
      while (!failure && next < items.length) {
        const i = next++;
        try {
          out[i] = await task(page, items[i]);
        } catch (error) {
          failure ??= { error };
        }
      }
    }),
  );
  if (failure) throw failure.error;
  return out;
}

/** What one page's share of a pass found, kept apart until every earlier share is committed. */
interface Part {
  offered: Offered[];
  leads: Lead[];
  skipped: string[];
  capped: string[];
  /** what else to commit */
  after: () => void;
}

/** Where a share's finds go, and what it reads of the crawl so far. */
interface Sink {
  skipped: string[];
  capped: string[];
  add: (o: Offered) => boolean;
  inertAt: (path: string) => Set<number>;
  /** switches the screen as it is to the owner's, and notes what appeared; the next load undoes it */
  note: (o: Offered) => Promise<boolean>;
}

/**
 * What to click on a route's other pages, by place in `here`. `again`: the first page's panel openers,
 * matched by name then order. `added`: new controls, not unsafe or alert ones, at most PER_LOOK alike.
 */
export function otherPageClicks(
  first: { triggers: readonly { name: string; sig: string }[]; openers: ReadonlySet<number> },
  here: readonly { name: string; inAlert: boolean; sig: string }[],
): { again: number[]; added: number[] } {
  const ids = (all: readonly { name: string }[]) =>
    all.map((t, i) => JSON.stringify([t.name, all.slice(0, i).filter((o) => o.name === t.name).length]));
  const firstIds = ids(first.triggers);
  const known = new Set(firstIds);
  const opened = new Set([...first.openers].map((i) => firstIds[i]));
  const taken = new Map<string, number>();
  const again: number[] = [];
  const added: number[] = [];
  for (const [i, id] of ids(here).entries()) {
    const t = here[i];
    if (opened.has(id)) again.push(i);
    else if (!known.has(id) && !t.inAlert && !UNSAFE.test(t.name)) {
      const same = taken.get(t.sig) ?? 0;
      taken.set(t.sig, same + 1);
      if (same < PER_LOOK) added.push(i);
    }
  }
  return { again, added };
}

// What runs in the page is text, not a function. Stryker instruments function source, which the
// page cannot run (stryker.config.json).

/** Every link's address. */
const LINKS = `[...document.querySelectorAll('a[href]')].map((a) => a.href)`;

/**
 * The visible pop-ups in document order, so the last is innermost: POPUPS's roles and expanded
 * boxes' lists. A closed one kept in the page is left out, so never innermost.
 */
const POPUP_LIST = `(() => {
  const all = new Set(document.querySelectorAll(${JSON.stringify(POPUPS)}));
  for (const box of document.querySelectorAll(${JSON.stringify(EXPANDED_BOX)}))
    for (const id of box.getAttribute('aria-controls').split(/\\s+/)) {
      const el = id ? document.getElementById(id) : null;
      if (el) all.add(el);
    }
  // A menu with no role: what an expanded button controls, drawn over the page. An accordion's
  // content is in the flow, so it is not one (panels.ts has those).
  for (const button of document.querySelectorAll('button[aria-expanded="true"][aria-controls]'))
    for (const id of button.getAttribute('aria-controls').split(/\\s+/)) {
      const el = id ? document.getElementById(id) : null;
      if (el && ['absolute', 'fixed'].includes(getComputedStyle(el).position)) all.add(el);
    }
  return [...all]
    .filter((el) => {
      const r = el.getBoundingClientRect();
      const style = getComputedStyle(el);
      return r.width > 0 && r.height > 0 && style.visibility !== 'hidden' && style.display !== 'none';
    })
    .sort((a, b) => (a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1));
})()`;

/**
 * Where the innermost pop-up is, for a locator. A box's list goes by id, as no role selector finds
 * it. Others go by their place among POPUPS's matches.
 */
const INNERMOST = `(() => {
  const list = ${POPUP_LIST};
  const top = list[list.length - 1];
  if (!top.matches(${JSON.stringify(POPUPS)})) return { id: top.id };
  return { nth: [...document.querySelectorAll(${JSON.stringify(POPUPS)})].indexOf(top) };
})()`;

/**
 * The visible pop-ups, each as its role and name (a box's list with no role is a `list`). A menu
 * only the expanded-button rule found is a `dropdown`: shot, and nothing is opened from it.
 */
const OPEN_NOW = `${POPUP_LIST}
  .map((el) => {
    const labelled = el.getAttribute('aria-labelledby');
    const byId = labelled
      ? labelled.split(/\\s+/).map((id) => document.getElementById(id)?.textContent ?? '').join(' ')
      : '';
    const opener = el.id ? document.querySelector('[aria-controls~="' + CSS.escape(el.id) + '"]') : null;
    const name = el.getAttribute('aria-label') || byId || el.querySelector('h1, h2, h3')?.textContent ||
      (el.getAttribute('role') ? '' : opener?.getAttribute('aria-label') || opener?.textContent) || '';
    const boxed = [...document.querySelectorAll(${JSON.stringify(EXPANDED_BOX)})]
      .some((b) => b.getAttribute('aria-controls').split(/\\s+/).includes(el.id));
    const bare = !boxed && !el.matches(${JSON.stringify(POPUPS)});
    return { role: bare ? 'dropdown' : el.getAttribute('role') || 'list', name: name.replace(/\\s+/g, ' ').trim() };
  })`;

/** The visible triggers under the page body or the topmost pop-up. */
const triggersExpression = (scope: Scope): string => `(() => {
  const popups = ${POPUP_LIST};
  const root = ${scope === 'body' ? 'document.body' : 'popups[popups.length - 1]'};
  // A pop-up still on its way after the click that opens it offers nothing yet.
  if (!root) return [];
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
async function triggersOf(page: Page, scope: Scope): Promise<{ name: string; inAlert: boolean; sig: string }[]> {
  return (await page.evaluate(triggersExpression(scope))) as {
    name: string;
    inAlert: boolean;
    sig: string;
  }[];
}

/** The nth visible trigger inside `scope`, in the order `triggersOf` lists them. */
async function triggerLocator(page: Page, scope: Scope, nth: number): Promise<Locator> {
  let root = page.locator('body');
  if (scope === 'popup') {
    // The same pop-up triggersExpression reads from, once one is open (a condition wait, its limit only a hang's end).
    await page.waitForFunction(`(${POPUP_LIST}).length > 0`, undefined, {
      timeout: CLICK_LIMIT_MS,
    });
    const at = (await page.evaluate(INNERMOST)) as { id: string } | { nth: number };
    root = 'id' in at ? page.locator(`[id=${JSON.stringify(at.id)}]`) : page.locator(POPUPS).nth(at.nth);
  }
  return root.locator(TRIGGERS).locator('visible=true').nth(nth);
}

/** Clicks the nth trigger, and waits out what that sets going. */
async function clickTrigger(page: Page, scope: Scope, nth: number): Promise<void> {
  await beforeClick(page);
  await click(await triggerLocator(page, scope, nth));
  await settle(page);
}

/**
 * Puts the saved entries in storage (`on`), or takes their keys out. True when storage changed, so
 * the page must reload.
 */
const storeExpression = (saved: Readonly<Record<string, string>>, on: boolean): string => `(() => {
  let changed = false;
  for (const [key, value] of Object.entries(${JSON.stringify(saved)})) {
    if (${on} ? localStorage.getItem(key) === value : localStorage.getItem(key) === null) continue;
    if (${on}) localStorage.setItem(key, value);
    else localStorage.removeItem(key);
    changed = true;
  }
  return changed;
})()`;

/**
 * Stops the page painting, which the crawl never reads: it still lays out, takes focus and answers
 * clicks. The next load paints again, and `replay`'s other callers, which take shots, never run this.
 */
const UNPAINT = `(() => {
  const style = document.createElement('style');
  style.textContent = 'html { opacity: 0 !important; }';
  document.head.append(style);
})()`;

/**
 * Whether the app gives any saved data: none, or an empty set, is a first visit only. Pass 3 probes
 * again with `saved` in storage: pop-ups needing it (remembered names) are otherwise unreachable.
 */
const savesAny = (seams: Seams): boolean => Object.keys(seams.saved ?? {}).length > 0;

/** One load of the address, refused when it is not a page. */
async function goto(page: Page, url: string): Promise<void> {
  const response = await page.goto(url, { waitUntil: 'load' });
  // A download (no response), or anything that is not a page: never taken for one.
  if (!response) throw new Error('a download');
  if (!/html/i.test(response.headers()['content-type'] ?? 'text/html')) throw new Error('not a page');
  if (response.headers()['content-disposition']?.startsWith('attachment')) throw new Error('a download');
}

async function load(page: Page, origin: string, path: string, seams: Seams, saved = false): Promise<void> {
  await seams.prepare?.(page);
  await watch(page);
  const url = new URL(path, origin).href;
  await goto(page, url);
  // Storage is the origin's, so it is set from the page itself, and the page loaded again to read it.
  if (savesAny(seams)) {
    // Ready first. Leaving code half loaded cancels it, and an app can reload on that, mid-load.
    // And an app still loading can write over the entries.
    await seams.ready?.(page);
    if (!((await page.evaluate(storeExpression(seams.saved!, saved))) as boolean)) return;
    await goto(page, url);
  }
  await seams.ready?.(page);
  await settle(page);
}

/**
 * Replays a click path on a freshly loaded page.
 *
 * @param page
 * @param origin the app's origin
 * @param path the start path
 * @param steps the clicks
 * @param seams what the app needs before each load
 * @param saved load with `seams.saved` in storage (keys marked `saved`)
 */
export async function replay(
  page: Page,
  origin: string,
  path: string,
  steps: Step[],
  seams: Seams,
  saved = false,
): Promise<void> {
  await load(page, origin, path, seams, saved);
  for (const step of steps) {
    if (step.kind === 'switch') await ownerSwitch(page, path, seams.owner!);
    else if (step.kind === 'owner') {
      if (!(await press(page, step, seams.owner!))) throw new Error(`"${step.name}" opened nothing`);
    } else if (step.kind) await panelStep(page, step);
    else await clickTrigger(page, step.scope, step.nth);
  }
}

/**
 * The crawl of one app, from `origin`.
 *
 * @param page a fresh page of the app's own test context
 * @param origin the app's origin
 * @param asked what the app needs before each load
 */
export async function crawl(page: Page, origin: string, asked: Seams = {}): Promise<Crawl> {
  // Unpainted before the app's ready, whose wait is when most of the painting happens.
  const seams: Seams = {
    ...asked,
    ready: async (p) => {
      await p.evaluate(UNPAINT);
      await asked.ready?.(p);
    },
  };
  const skipped: string[] = [];
  const capped: string[] = [];
  const seen = new Set<string>();
  const queue = ['/'];
  const pages = [page, ...(seams.more ?? [])];
  /** what loading each path ahead found: its links, or why it would not load */
  const ahead = new Map<string, { links: string[] } | { error: unknown }>();
  const tryLoad = async (on: Page, path: string): Promise<{ links: string[] } | { error: unknown }> => {
    try {
      await load(on, origin, path, seams);
    } catch (error) {
      rethrowHang(error);
      return { error };
    }
    return { links: await linksOf(on, origin) };
  };
  while (queue.length > 0) {
    const path = queue.shift()!;
    if (seen.has(path)) continue;
    if (seen.size >= MAX_PAGES) {
      capped.push(`pages: stopped at ${MAX_PAGES}, ${path} and ${queue.length} more were not loaded`);
      break;
    }
    // The queue's next paths load on every page at once, and are still read in the queue's order.
    if (!ahead.has(path)) {
      const next = [...new Set([path, ...queue])].filter((p) => !seen.has(p) && !ahead.has(p));
      const wave = next.slice(0, Math.min(pages.length, MAX_PAGES - seen.size));
      const results = await onPages(pages, wave, tryLoad);
      wave.forEach((p, i) => ahead.set(p, results[i]));
    }
    const result = ahead.get(path)!;
    ahead.delete(path);
    if ('error' in result) {
      // A link to a download, or a page that will not load: noted, and the crawl goes on.
      const why = String(result.error instanceof Error ? result.error.message : result.error).split('\n')[0];
      skipped.push(`${path}: ${/Download is starting/.test(why) ? 'a download' : why}`);
      continue;
    }
    seen.add(path);
    queue.push(...result.links);
  }
  let patterns = inferPatterns([...seen]);
  const offered: Offered[] = [];
  const known = new Set<string>();
  const add = (o: Offered) => {
    if (known.has(o.key)) return;
    known.add(o.key);
    offered.push(o);
  };
  const inert = new Map<string, Set<number>>();
  /** the body triggers of a page that the pop-up pass saw open nothing */
  const inertAt = (path: string): Set<number> => {
    if (!inert.has(path)) inert.set(path, new Set());
    return inert.get(path)!;
  };
  const leads: Lead[] = [];
  const noteOn = async (on: Page, at: Offered, into: Part): Promise<boolean> => {
    if (!seams.owner) return false;
    try {
      const lead = await look(on, at, seams.owner);
      if (lead) into.leads.push(lead);
    } catch (error) {
      rethrowHang(error);
      // Her switch failing on one screen costs that screen, not the visitor's crawl.
      into.skipped.push(`${at.key} as the owner: ${String(error).split('\n')[0]}`);
    }
    return true;
  };
  const commit = (parts: readonly Part[]): void => {
    for (const part of parts) {
      part.offered.forEach(add);
      leads.push(...part.leads);
      skipped.push(...part.skipped);
      capped.push(...part.capped);
      part.after();
    }
  };
  /**
   * Runs a pass over `items` on every page, committing each item's finds in the items' order. An item
   * `hold` takes is not committed: its finds go to `hold`, for a later commit.
   */
  const pass = async <T>(
    items: readonly T[],
    task: (on: Page, item: T, sink: Sink) => Promise<(() => void) | void>,
    hold?: (item: T, part: Part) => boolean,
  ): Promise<void> => {
    const parts = await onPages(pages, items, async (on, item) => {
      const part: Part = { offered: [], leads: [], skipped: [], capped: [], after: () => undefined };
      const own = new Set<string>();
      const after = await task(on, item, {
        skipped: part.skipped,
        capped: part.capped,
        inertAt,
        add: (o) => {
          if (known.has(o.key) || own.has(o.key)) return false;
          own.add(o.key);
          part.offered.push(o);
          return true;
        },
        note: (o) => noteOn(on, o, part),
      });
      if (after) part.after = after;
      return part;
    });
    commit(parts.filter((part, i) => !hold?.(items[i], part)));
  };
  const routes: { route: string; path: string }[] = [];
  let started = 0;
  const pathOf = (route: string): string => [...seen].find((p) => patternOf(p, patterns) === route) ?? route;
  const visit = async (on: Page, route: string, sink: Sink) => {
    const path = pathOf(route);
    // No total yet: probing the routes can add more (ci#435).
    console.log(`finding routes: ${++started} so far`);
    sink.add({ key: keyOf(route), route, path, open: [], steps: [] });
    await probe(on, origin, { ...startOf(route, path), saved: false }, seams, sink);
    return () => void routes.push({ route, path });
  };
  // Every blank probe is handed out before any saved-data one, which an idle page takes beside
  // pass 2. Those finds are committed last, so a pop-up both reach stays a first visit's.
  const savedProbe = (on: Page, { route, path }: { route: string; path: string }, sink: Sink) =>
    // Its own record of inert controls: pass 4 reads the blank probe's alone.
    probe(on, origin, { ...startOf(route, path), saved: true }, seams, { ...sink, inertAt: () => new Set() });
  /** the finds of pass 3 made early, in the routes' order */
  const early: Part[] = [];
  const probedEarly = new Set<string>();
  await pass(
    [
      ...patterns.map((route) => ({ route, saved: false })),
      ...(savesAny(seams) ? patterns.map((route) => ({ route, saved: true })) : []),
    ],
    async (on, { route, saved }, sink) => {
      if (!saved) return visit(on, route, sink);
      const path = pathOf(route);
      probedEarly.add(path);
      return savedProbe(on, { route, path }, sink);
    },
    ({ saved }, part) => saved && early.push(part) > 0,
  );
  if (seams.panels !== false) {
    const withPanels = new Set<string>();
    const found = new Set<string>();
    /** each route's first page's controls, and which of them opened a panel */
    const firsts = new Map<string, Parameters<typeof otherPageClicks>[0]>();
    const pass4 = async (on: Page, sink: Sink, route: string, path: string, base: Open[], only: Set<number>) => {
      const res = await panelPass(on, coreOf(on, origin, { route, path }, seams, sink), {
        route,
        path,
        base,
        only,
      });
      return () => {
        if (res.found) withPanels.add(route);
        if (base.length === 0) firsts.set(route, { triggers: res.triggers, openers: res.openers });
        for (const l of res.links) found.add(l);
      };
    };
    await pass(routes, (on, { route, path }, sink) => pass4(on, sink, route, path, [], inertAt(path)));
    await pass(routes, (on, { route, path }, sink) =>
      viewPass(on, coreOf(on, origin, { route, path }, seams, sink), { route, path, base: [] }),
    );
    /** the pages pass 4 has looked at after their route's first */
    const looked = new Set<string>();
    // Pages linked only from inside a panel or tab (a game's calculator, say) join the crawl. Their routes' pages
    // are looked at in turn.
    for (let round = 0; round < PANEL_ROUNDS; round++) {
      const linked = [...found];
      found.clear();
      const loads = await onPages(pages, linked, tryLoad);
      // A link that is not a page is left out, as in pass 1.
      linked.forEach((path, i) => void ('links' in loads[i] && seen.add(path)));
      patterns = inferPatterns([...seen]);
      // Folding the new pages changed a route's name: the page already visited is not visited again.
      const fresh = patterns.filter((route) => {
        const first = [...seen].find((p) => patternOf(p, patterns) === route)!;
        return !routes.some((r) => r.path === first);
      });
      await pass(fresh, async (on, route, sink) => {
        const visited = await visit(on, route, sink);
        const path = [...seen].find((p) => patternOf(p, patterns) === route)!;
        const looked = await pass4(on, sink, route, path, [], inertAt(path));
        return () => {
          visited();
          looked();
        };
      });
      // A route with a panel (with `everyPage`, every route) is visited on its other pages, keyed by its
      // parameters.
      for (const route of seams.everyPage ? routes.map((r) => r.route) : withPanels) {
        const first = routes.find((r) => r.route === route)!.path;
        const now = patternOf(first, patterns);
        const others = [...seen].filter((p) => patternOf(p, patterns) === now && p !== first);
        const limit = seams.everyPage ? others.length : MAX_PAGES_PER_ROUTE - 1;
        const todo = others.slice(0, limit).filter((p) => !looked.has(p));
        for (const path of todo) looked.add(path);
        await pass(todo, async (on, path, sink) => {
          const base = [{ role: 'page', name: pageName(now, path) }];
          if (seams.everyPage) sink.add({ key: keyOf(route, base), route, path, open: base, steps: [] });
          await replay(on, origin, path, [], seams);
          const { again, added } = otherPageClicks(firsts.get(route)!, await triggersOf(on, 'body'));
          // The added controls are probed as a first page's are, so pass 4 clicks only those that open no pop-up.
          // Their pop-ups are offered only with `everyPage`.
          const at = { ...startOf(route, path), open: base, saved: false };
          await probe(on, origin, at, seams, sink, { controls: new Set(added), offer: seams.everyPage === true });
          return pass4(on, sink, route, path, base, new Set([...again, ...added.filter((i) => inertAt(path).has(i))]));
        });
      }
    }
    for (const route of seams.everyPage ? [] : withPanels) {
      const first = routes.find((r) => r.route === route)!.path;
      const now = patternOf(first, patterns);
      const pages = [...seen].filter((p) => patternOf(p, patterns) === now).length;
      if (pages > MAX_PAGES_PER_ROUTE) capped.push(`${route}: only ${MAX_PAGES_PER_ROUTE} of ${pages} pages visited`);
    }
  }
  // Pass 3, after the blank one, so a pop-up both reach is kept as a first visit's. What ran early is
  // committed here, and only the routes found since are probed now.
  commit(early);
  if (savesAny(seams))
    await pass(
      routes.filter((r) => !probedEarly.has(r.path)),
      (on, r, sink) => savedProbe(on, r, sink),
    );
  if (seams.owner)
    await ownerPass(
      {
        each: (items, task) => onPages(pages, items, task),
        replayTo: (path, steps, on) => replay(on, origin, path, steps, seams),
        add,
        skipped,
        routeOf: (path) => {
          const route = patternOf(path, patterns);
          return { route, visited: routes.some((r) => patternOf(r.path, patterns) === route) };
        },
      },
      seams.owner,
      leads,
    );
  // Pages found later can fold into a one-page route's pattern, renaming it: the keys follow.
  const named = new Map<string, Offered>();
  for (const o of offered) {
    const route = patternOf(o.path, patterns);
    const key = keyOf(route, o.open);
    named.set(key, { ...o, route, key });
  }
  // Two names that fold into one are one control.
  return { offered: [...named.values()], skipped: [...new Set(skipped)], capped: [...new Set(capped)] };
}

/** What panels.ts takes from the crawl, for one page. */
function coreOf(
  page: Page,
  origin: string,
  { route, path }: { route: string; path: string },
  seams: Seams,
  { add, note, skipped }: Sink,
): Core {
  return {
    replayTo: (steps) => replay(page, origin, path, steps, seams),
    triggers: () => triggersOf(page, 'body'),
    clickTrigger: (nth) => clickTrigger(page, 'body', nth),
    skip: (why) => void skipped.push(`${route}: ${why}`),
    links: () => linksOf(page, origin),
    add: async (o) => add(o) && note(o),
    show: async (o) => {
      if (!add(o) || !seams.owner) return;
      try {
        // Her own shot of it, with no lead: what her controls open is found from the plain view.
        if (await look(page, o, seams.owner)) {
          const open = [...o.open, AS_OWNER];
          add({ ...o, key: keyOf(route, open), open, steps: [...o.steps, SWITCH] });
        }
      } catch (error) {
        rethrowHang(error);
        skipped.push(`${o.key} as the owner: ${String(error).split('\n')[0]}`);
      }
    },
  };
}

interface Frame {
  route: string;
  path: string;
  open: Open[];
  steps: Step[];
  scope: Scope;
  depth: number;
  saved: boolean;
}

/** Where probing a page starts: its body, nothing open, no clicks yet. */
const startOf = (route: string, path: string): Omit<Frame, 'saved'> => ({
  route,
  path,
  open: [],
  steps: [],
  scope: 'body',
  depth: 0,
});

/**
 * Pass 2 activates `aria-haspopup`, `aria-expanded` or `aria-controls` controls, each from a fresh
 * load. It records what opens, DEPTH levels down. `Offered.steps` keeps clicks for generate.ts.
 */
async function probe(
  page: Page,
  origin: string,
  at: Frame,
  seams: Seams,
  sink: Sink,
  /**
   * the only controls to activate on the page as loaded, and whether to offer what they open. Without
   * it, every control is; a pop-up's own always are.
   */
  only?: { controls: ReadonlySet<number>; offer: boolean },
): Promise<void> {
  if (at.depth >= DEPTH) return;
  await replay(page, origin, at.path, at.steps, seams, at.saved);
  const all = await triggersOf(page, at.scope);
  const names = all.map((t) => t.name).join('|');
  const probed = new Map<string, number>();
  let looked = 0;
  for (const [nth, t] of all.entries()) {
    if (only && !only.controls.has(nth)) continue;
    if (t.inAlert || UNSAFE.test(t.name)) {
      sink.skipped.push(`${at.route}: "${t.name}" (${t.inAlert ? 'inside an alert dialog' : 'a destructive name'})`);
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
      await clickTrigger(page, at.scope, nth);
    } catch (error) {
      rethrowHang(error);
      // Covered, off screen or not clickable: noted, and the page is put back as it was.
      sink.skipped.push(`${at.route}: "${t.name}" (could not be clicked)`);
      await replay(page, origin, at.path, at.steps, seams, at.saved);
      continue;
    }
    const now = await openNow(page);
    const opened = now.length > before.length;
    if (!opened) {
      if (at.depth === 0) sink.inertAt(at.path).add(nth);
      // A control that opens nothing may still have changed the page (a toggle, a link): start again if it did.
      const left = await triggersOf(page, at.scope);
      if (left.map((n) => n.name).join('|') !== names) await replay(page, origin, at.path, at.steps, seams, at.saved);
      continue;
    }
    const fresh = now.filter((o) => !before.some((b) => b.role === o.role && b.name === o.name));
    const open = [...at.open, ...fresh];
    const steps = [...at.steps, { scope: at.scope, nth, name: t.name }];
    const found: Offered = {
      key: keyOf(at.route, open),
      route: at.route,
      path: at.path,
      open,
      steps,
    };
    if (at.saved) found.saved = true;
    const added = (only?.offer ?? true) && sink.add(found);
    // A dropdown is only looked at. A screen found from inside one would replace the one found from
    // the page, under its name.
    if (fresh.length > 0 && fresh.every((o) => o.role === 'dropdown')) {
      await replay(page, origin, at.path, at.steps, seams, at.saved);
      continue;
    }
    // While it is open. The load below undoes the switch.
    if (added && !at.saved) await sink.note(found);
    // With saved data, a first-visit pop-up is looked inside again: its box may now offer a list.
    if (added || at.saved) {
      await probe(page, origin, { ...at, open, steps, scope: 'popup', depth: at.depth + 1 }, seams, sink);
    }
    // What is open now is not the page we were probing: back to it.
    await replay(page, origin, at.path, at.steps, seams, at.saved);
  }
  // The page itself, last: it is loaded, and nothing is open.
  if (at.depth === 0 && !at.saved)
    await sink.note({ key: keyOf(at.route, at.open), route: at.route, path: at.path, open: at.open, steps: at.steps });
}
