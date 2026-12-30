// The crawl (ci#317, step 2): what a web app offers, found in the browser. It is synced next to the
// coverage spec and runs in the app's Playwright run. It imports only types from Playwright and its own
// folder's files.
//
// No timer decides anything: what a click opened is read once the page has nothing left to do (settle.ts).
import { keyOf, pageName } from './keys.ts';
import type { Offered, Open, Page, Scope, Step } from './keys.ts';
import { MAX_PAGES_PER_ROUTE, goneWhy, idsOf, panelPass, panelStep } from './panels.ts';
import type { Core } from './panels.ts';
import { look, ownerPass, ownerSwitch, press } from './owner.ts';
import type { Lead, Owner } from './owner.ts';
import { inferPatterns, patternOf } from './patterns.ts';
import { HANDLED_LIMIT_MS, rethrowHang, settle, watch } from './settle.ts';
import { must } from '../lib/must.ts';
import { linksOf, openNow, triggersOf, placeOf, clickTrigger } from './triggers.ts';

export type { Offered, Page, Step } from './keys.ts';

const MAX_PAGES = 120;

const MAX_TRIGGERS = 60;

/** How many controls that look alike are probed. */
const PER_LOOK = 2;

/** Rounds of pages found inside panels, each looked at in turn, before the crawl stops following them. */
const PANEL_ROUNDS = 3;

const DEPTH = 2;

/**
 * Destructive names and `alertdialog` controls are never activated; they're listed as `skipped`. A
 * control opening nothing isn't an error.
 */
const UNSAFE = /\b(delete|remove|sign out|log out|discard|reset|clear|erase)\b/i;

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
  /** the paths whose panels and tabs pass 4 looked for (`missedKeys` in compare.ts). None from an older copy. */
  looked?: string[];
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
          out[i] = await task(page, must(items[i]));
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
  inertAt: (path: string) => Set<string>;
  /** switches the screen as it is to the owner's, and notes what appeared; the next load undoes it */
  note: (o: Offered) => Promise<boolean>;
}

/**
 * What to click on a route's other pages, by `idsOf` of `here`. `again`: the first page's panel openers,
 * matched by name then order. `added`: new controls, not unsafe or alert ones, at most PER_LOOK alike.
 */
export function otherPageClicks(
  first: { triggers: readonly { name: string; sig: string }[]; openers: ReadonlySet<string> },
  here: readonly { name: string; inAlert: boolean; sig: string }[],
): { again: string[]; added: string[] } {
  const known = new Set(idsOf(first.triggers));
  const taken = new Map<string, number>();
  const again: string[] = [];
  const added: string[] = [];
  for (const [i, id] of idsOf(here).entries()) {
    const t = must(here[i]);
    if (first.openers.has(id)) again.push(id);
    else if (!known.has(id) && !t.inAlert && !UNSAFE.test(t.name)) {
      const same = taken.get(t.sig) ?? 0;
      taken.set(t.sig, same + 1);
      if (same < PER_LOOK) added.push(id);
    }
  }
  return { again, added };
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
    // Nothing to change: the page stands, and only has to settle.
    if (!((await page.evaluate(storeExpression(must(seams.saved), saved))) as boolean)) return settle(page);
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
 * @param options
 * @param options.steps the clicks
 * @param options.seams what the app needs before each load
 * @param options.saved load with `seams.saved` in storage (keys marked `saved`)
 */
export async function replay(
  page: Page,
  origin: string,
  path: string,
  { steps, seams, saved = false }: { steps: Step[]; seams: Seams; saved?: boolean },
): Promise<void> {
  await load(page, origin, path, seams, saved);
  for (const step of steps) {
    if (step.kind === 'switch') await ownerSwitch(page, path, must(seams.owner));
    else if (step.kind === 'owner') {
      if (!(await press(page, step, must(seams.owner), true))) throw new Error(`"${step.name}" opened nothing`);
    } else if (step.kind) await panelStep(page, step, HANDLED_LIMIT_MS);
    // A replayed control was clicked before, so a slow page isn't taken for a covered control.
    else {
      // A name that changes, such as a count, leaves the position.
      const place = (await placeOf(page, step.scope, step.nth, step.name)) ?? step.nth;
      await clickTrigger(page, step.scope, place, undefined, HANDLED_LIMIT_MS);
    }
  }
}

type Loaded = { links: string[] } | { error: unknown };

/** Pass 1: every page the links reach, breadth first, each added to `seen`. */
async function loadLinked({
  pages,
  tryLoad,
  seen,
  skipped,
  capped,
}: {
  pages: Page[];
  tryLoad: (on: Page, path: string) => Promise<Loaded>;
  seen: Set<string>;
  skipped: string[];
  capped: string[];
}) {
  const queue = ['/'];
  /** what loading each path ahead found: its links, or why it would not load */
  const ahead = new Map<string, Loaded>();
  while (queue.length > 0) {
    const path = must(queue.shift());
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
      wave.forEach((p, i) => ahead.set(p, must(results[i])));
    }
    const result = must(ahead.get(path));
    ahead.delete(path);
    if ('error' in result) {
      // A link to a download, or a page that will not load: noted, and the crawl goes on.
      const why = String(result.error instanceof Error ? result.error.message : result.error).split('\n', 1)[0] ?? '';
      skipped.push(`${path}: ${/Download is starting/.test(why) ? 'a download' : why}`);
      continue;
    }
    seen.add(path);
    queue.push(...result.links);
  }
}

/** Gathers each pass's finds, committed in the order of its items. */
function collector(pages: Page[], seams: Seams) {
  const skipped: string[] = [];
  const capped: string[] = [];
  const offered: Offered[] = [];
  const known = new Set<string>();
  const add = (o: Offered) => {
    if (known.has(o.key)) return;
    known.add(o.key);
    offered.push(o);
  };
  const inert = new Map<string, Set<string>>();
  /** the body triggers of a page that the pop-up pass saw open nothing */
  const inertAt = (path: string): Set<string> => {
    if (!inert.has(path)) inert.set(path, new Set());
    return must(inert.get(path));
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
    task: (on: Page, item: T, sink: Sink) => Promise<(() => void) | undefined>,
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
    commit(parts.filter((part, i) => !hold?.(must(items[i]), part)));
  };
  return { offered, known, leads, skipped, capped, add, inertAt, commit, pass };
}

/** The pages a crawl knows, and the names their routes have so far: both grow as pass 4 finds more. */
type Site = {
  patterns: string[];
  seen: Set<string>;
  routes: { route: string; path: string }[];
  /** the pages a panel pass looked inside */
  inside: Set<string>;
};

type PanelRun = {
  origin: string;
  seams: Seams;
  pages: Page[];
  site: Site;
  finds: ReturnType<typeof collector>;
  tryLoad: (on: Page, path: string) => Promise<Loaded>;
  visit: (on: Page, route: string, sink: Sink) => Promise<() => void>;
};

/** Pass 4: each page's panels, then the pages linked only from inside one. */
async function panelPasses({ origin, seams, pages, site, finds, tryLoad, visit }: PanelRun) {
  const { seen, routes, inside } = site;
  const { pass, inertAt, capped } = finds;
  const withPanels = new Set<string>();
  const found = new Set<string>();
  /** each route's first page's controls, and which of them opened a panel */
  const firsts = new Map<string, Parameters<typeof otherPageClicks>[0]>();
  const pass4 = async (
    on: Page,
    sink: Sink,
    { route, path }: { route: string; path: string },
    base: Open[],
    only: Set<string>,
  ) => {
    const res = await panelPass(on, coreOf(on, origin, { route, path }, seams, sink), {
      route,
      path,
      base,
      only,
    });
    return () => {
      inside.add(path);
      if (res.found) withPanels.add(route);
      if (base.length === 0) firsts.set(route, { triggers: res.triggers, openers: res.openers });
      for (const l of res.links) found.add(l);
    };
  };
  await pass(routes, (on, { route, path }, sink) => pass4(on, sink, { route, path }, [], inertAt(path)));
  /** the pages pass 4 has looked at after their route's first */
  const looked = new Set<string>();
  // Pages linked only from inside a panel or tab (a game's calculator, say) join the crawl. Their routes' pages
  // are looked at in turn.
  for (let round = 0; round < PANEL_ROUNDS; round++) {
    const linked = [...found];
    found.clear();
    const loads = await onPages(pages, linked, tryLoad);
    // A link that is not a page is left out, as in pass 1.
    linked.forEach((path, i) => void ('links' in must(loads[i]) && seen.add(path)));
    site.patterns = inferPatterns([...seen]);
    // Folding the new pages changed a route's name: the page already visited is not visited again.
    const fresh = site.patterns.filter((route) => {
      const first = must([...seen].find((p) => patternOf(p, site.patterns) === route));
      return !routes.some((r) => r.path === first);
    });
    await pass(fresh, async (on, route, sink) => {
      const visited = await visit(on, route, sink);
      const path = must([...seen].find((p) => patternOf(p, site.patterns) === route));
      const looked = await pass4(on, sink, { route, path }, [], inertAt(path));
      return () => {
        visited();
        looked();
      };
    });
    // A route with a panel (with `everyPage`, every route) is visited on its other pages, keyed by its
    // parameters.
    for (const route of seams.everyPage ? routes.map((r) => r.route) : withPanels) {
      const first = must(routes.find((r) => r.route === route)).path;
      const now = patternOf(first, site.patterns);
      const others = [...seen].filter((p) => patternOf(p, site.patterns) === now && p !== first);
      const limit = seams.everyPage ? others.length : MAX_PAGES_PER_ROUTE - 1;
      const todo = others.slice(0, limit).filter((p) => !looked.has(p));
      for (const path of todo) looked.add(path);
      await pass(todo, async (on, path, sink) => {
        const base = [{ role: 'page', name: pageName(now, path) }];
        if (seams.everyPage) sink.add({ key: keyOf(route, base), route, path, open: base, steps: [] });
        await replay(on, origin, path, { steps: [], seams });
        const { again, added } = otherPageClicks(must(firsts.get(route)), await triggersOf(on, 'body'));
        // The added controls are probed as a first page's are, so pass 4 clicks only those that open no pop-up.
        // Their pop-ups are offered only with `everyPage`.
        const at = { ...startOf(route, path), open: base, saved: false };
        await probe(on, origin, at, seams, {
          sink,
          only: { controls: new Set(added), offer: seams.everyPage === true },
        });
        return pass4(
          on,
          sink,
          { route, path },
          base,
          new Set([...again, ...added.filter((id) => inertAt(path).has(id))]),
        );
      });
    }
  }
  for (const route of seams.everyPage ? [] : withPanels) {
    const first = must(routes.find((r) => r.route === route)).path;
    const now = patternOf(first, site.patterns);
    const pages = [...seen].filter((p) => patternOf(p, site.patterns) === now).length;
    if (pages > MAX_PAGES_PER_ROUTE) capped.push(`${route}: only ${MAX_PAGES_PER_ROUTE} of ${pages} pages visited`);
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
  const seen = new Set<string>();
  const pages = [page, ...(seams.more ?? [])];
  const tryLoad = async (on: Page, path: string): Promise<Loaded> => {
    try {
      await load(on, origin, path, seams);
    } catch (error) {
      rethrowHang(error);
      return { error };
    }
    return { links: await linksOf(on, origin) };
  };
  const finds = collector(pages, seams);
  const { add, pass, commit, skipped, capped, offered, leads } = finds;
  await loadLinked({ pages, tryLoad, seen, skipped, capped });
  const site: Site = { patterns: inferPatterns([...seen]), seen, routes: [], inside: new Set() };
  const { routes, inside } = site;
  let started = 0;
  const pathOf = (route: string): string => [...seen].find((p) => patternOf(p, site.patterns) === route) ?? route;
  const visit = async (on: Page, route: string, sink: Sink) => {
    const path = pathOf(route);
    // No total yet: probing the routes can add more (ci#435).
    console.log(`finding routes: ${++started} so far`);
    sink.add({ key: keyOf(route), route, path, open: [], steps: [] });
    await probe(on, origin, { ...startOf(route, path), saved: false }, seams, { sink });
    return () => void routes.push({ route, path });
  };
  // Every blank probe is handed out before any saved-data one, which an idle page takes beside
  // pass 2. Those finds are committed last, so a pop-up both reach stays a first visit's.
  const savedProbe = async (on: Page, { route, path }: { route: string; path: string }, sink: Sink) => {
    // Its own record of inert controls: pass 4 reads the blank probe's alone.
    await probe(on, origin, { ...startOf(route, path), saved: true }, seams, {
      sink: { ...sink, inertAt: () => new Set() },
    });
    return undefined;
  };
  /** the finds of pass 3 made early, in the routes' order */
  const early: Part[] = [];
  const probedEarly = new Set<string>();
  await pass(
    [
      ...site.patterns.map((route) => ({ route, saved: false })),
      ...(savesAny(seams) ? site.patterns.map((route) => ({ route, saved: true })) : []),
    ],
    async (on, { route, saved }, sink) => {
      if (!saved) return visit(on, route, sink);
      const path = pathOf(route);
      probedEarly.add(path);
      return savedProbe(on, { route, path }, sink);
    },
    ({ saved }, part) => saved && early.push(part) > 0,
  );
  if (seams.panels !== false) await panelPasses({ origin, seams, pages, site, finds, tryLoad, visit });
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
        replayTo: (path, steps, on) => replay(on, origin, path, { steps, seams }),
        add,
        skipped,
        routeOf: (path) => {
          const route = patternOf(path, site.patterns);
          return { route, visited: routes.some((r) => patternOf(r.path, site.patterns) === route) };
        },
      },
      seams.owner,
      leads,
    );
  // Pages found later can fold into a one-page route's pattern, renaming it: the keys follow.
  const named = new Map<string, Offered>();
  for (const o of offered) {
    const route = patternOf(o.path, site.patterns);
    const key = keyOf(route, o.open);
    named.set(key, { ...o, route, key });
  }
  // Two names that fold into one are one control.
  return {
    offered: [...named.values()],
    skipped: [...new Set(skipped)],
    capped: [...new Set(capped)],
    looked: [...inside],
  };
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
    replayTo: (steps) => replay(page, origin, path, { steps, seams }),
    triggers: () => triggersOf(page, 'body'),
    clickTrigger: (nth, name) => clickTrigger(page, 'body', nth, name),
    skip: (why) => void skipped.push(`${route}: ${why}`),
    links: () => linksOf(page, origin),
    add: async (o) => add(o) && note(o),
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

type Probing = {
  origin: string;
  at: Frame;
  seams: Seams;
  sink: Sink;
  only?: { controls: ReadonlySet<string>; offer: boolean };
};

/**
 * The controls worth clicking: each look probed twice at most, up to the cap, destructive ones noted.
 *
 * @yields {{ nth: number; t: Trigger }} each control to click and its place among all of them.
 */
function* worthClicking(
  all: Awaited<ReturnType<typeof triggersOf>>,
  ids: string[],
  { only, at, sink }: Pick<Probing, 'only' | 'at' | 'sink'>,
) {
  const probed = new Map<string, number>();
  let looked = 0;
  for (const [nth, t] of all.entries()) {
    if (only && !only.controls.has(must(ids[nth]))) continue;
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
      return;
    }
    looked += 1;
    yield { nth, t };
  }
}

/** Clicks one control, records what opens and looks inside it, then puts the page back. */
async function activate(
  page: Page,
  { origin, at, seams, sink, only }: Probing,
  { nth, t, id, names }: { nth: number; t: Awaited<ReturnType<typeof triggersOf>>[number]; id: string; names: string },
): Promise<void> {
  const before = await openNow(page);
  let place: number;
  try {
    place = await clickTrigger(page, at.scope, nth, t.name);
  } catch (error) {
    rethrowHang(error);
    // Covered, off screen or not clickable: noted, and the page is put back as it was.
    sink.skipped.push(`${at.route}: "${t.name}" (could not be clicked)`);
    await replay(page, origin, at.path, { steps: at.steps, seams, saved: at.saved });
    return;
  }
  const now = await openNow(page);
  const opened = now.length > before.length;
  if (!opened) {
    if (at.depth === 0) sink.inertAt(at.path).add(id);
    // A control that opens nothing may still have changed the page (a toggle, a link): start again if it did.
    const left = await triggersOf(page, at.scope);
    if (left.map((n) => n.name).join('|') !== names)
      await replay(page, origin, at.path, { steps: at.steps, seams, saved: at.saved });
    return;
  }
  const fresh = now.filter((o) => !before.some((b) => b.role === o.role && b.name === o.name));
  const open = [...at.open, ...fresh];
  const steps = [...at.steps, { scope: at.scope, nth: place, name: t.name }];
  const found: Offered = {
    key: keyOf(at.route, open),
    route: at.route,
    path: at.path,
    open,
    steps,
  };
  if (at.saved) found.saved = true;
  const added = (only?.offer ?? true) && sink.add(found);
  // While it is open. The load below undoes the switch.
  if (added && !at.saved) await sink.note(found);
  // With saved data, a first-visit pop-up is looked inside again: its box may now offer a list.
  if (added || at.saved) {
    await probe(page, origin, { ...at, open, steps, scope: 'popup', depth: at.depth + 1 }, seams, { sink });
  }
  // What is open now is not the page we were probing: back to it.
  await replay(page, origin, at.path, { steps: at.steps, seams, saved: at.saved });
}

/**
 * Pass 2 activates `aria-haspopup`, `aria-expanded` or `aria-controls` controls, each from a fresh
 * load. It records what opens, DEPTH levels down. `Offered.steps` keeps clicks for generate.ts.
 */
async function probe(
  page: Page,
  origin: string,
  at: Frame,
  seams: Seams,
  {
    sink,
    only,
  }: {
    sink: Sink;
    /**
     * the only controls to activate on the page as loaded, and whether to offer what they open.
     * Without it, every control is; a pop-up's own always are.
     */
    only?: { controls: ReadonlySet<string>; offer: boolean };
  },
): Promise<void> {
  if (at.depth >= DEPTH) return;
  await replay(page, origin, at.path, { steps: at.steps, seams, saved: at.saved });
  const all = await triggersOf(page, at.scope);
  const names = all.map((t) => t.name).join('|');
  const ids = idsOf(all);
  for (const id of only?.controls ?? []) if (!ids.includes(id)) sink.skipped.push(`${at.route}: ${goneWhy(id)}`);
  for (const { nth, t } of worthClicking(all, ids, { only, at, sink })) {
    await activate(page, { origin, at, seams, sink, only }, { nth, t, id: must(ids[nth]), names });
  }
  // The page itself, last: it is loaded, and nothing is open.
  if (at.depth === 0 && !at.saved)
    await sink.note({ key: keyOf(at.route, at.open), route: at.route, path: at.path, open: at.open, steps: at.steps });
}
