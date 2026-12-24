// The crawl (ci#317, step 2): what a web app offers, found in the browser.
// Synced into each app next to the coverage spec, so it runs in the app's own
// Playwright run, WebKit, against the same stubbed API as the visual shots; it
// imports only types from Playwright and its own folder's files.
//
// Three passes:
//   1. Paths. From `/`, follow every same-origin `a[href]` (query and hash
//      dropped), loading each page once, up to MAX_PAGES. `inferPatterns`
//      folds the paths into route patterns, and the first path of each
//      pattern is its representative.
//   2. Pop-ups. On each representative, every control with `aria-haspopup`,
//      `aria-expanded` or `aria-controls` is activated on a freshly loaded
//      page. What opens (a `dialog`, `alertdialog`, `menu` or `listbox` that
//      was not open before, or whatever an expanded `combobox` names in its
//      `aria-controls`, whatever its role: a box's list of suggestions that
//      holds buttons is a `group`) is recorded by role and accessible name,
//      and its own controls are activated the same way, up to DEPTH levels.
//      Each probe starts from a fresh load of the page, so no state carries
//      over, and the path of clicks that reached a pop-up is kept as `via`
//      for the report and for the generated shot to replay (generate.ts).
//   3. Saved data. When the app gives `saved` (the localStorage a device
//      that has used it keeps: remembered names, a game in progress), every
//      representative is probed again with it in storage, and what only
//      opens then is kept, marked `saved` so its shot is taken with it too.
//      A pop-up that needs saved data (a name box's list of the names this
//      phone remembers) is otherwise out of the crawl's reach, as it starts
//      each page from a blank device. Every other load has those keys taken
//      out of storage, so passes 1 and 2 stay a first visit.
//
// Safety: a control named Delete, Remove, Sign out, Discard, Reset or Clear
// (UNSAFE), or inside an `alertdialog`, is never activated: it is listed as
// `skipped`, for the report to name. A control that opens nothing is not an
// error; only a pop-up is recorded.
//
// A route's other pages (a game each, say) are looked at after its first (panels.ts). There the controls
// that opened a panel on the first page are found again by name, not by place, and a control the first
// page lacks is clicked too (`otherPageClicks`). With `everyPage`, every page of every route is looked at
// (of the pages the crawl loads: pass 1's, up to MAX_PAGES, and those found inside panels), and the pop-ups
// of the controls only it has are offered too.
//
// No timer: a click waits for a pop-up to appear (a condition wait whose own
// limit, OPEN_LIMIT_MS, only decides "this opens nothing") and a page is
// ready on the load state.

import { keyOf } from './keys.ts';
import type { Locator, Offered, Open, Page, Scope, Step } from './keys.ts';
export type { Offered, Page, Step } from './keys.ts';
import { MAX_PAGES_PER_ROUTE, panelPass, panelStep } from './panels.ts';
import type { Core } from './panels.ts';
import { inferPatterns, patternOf } from './patterns.ts';

const MAX_PAGES = 120;
const MAX_TRIGGERS = 60;
/** How many controls that look alike are probed. */
const PER_LOOK = 2;
/** Rounds of pages found inside panels, each looked at in turn, before the crawl stops following them. */
const PANEL_ROUNDS = 3;
const DEPTH = 2;
/** How long a click waits for a pop-up before the control counts as opening none: a limit, never the success path. */
const OPEN_LIMIT_MS = 1500;
/** How long a click waits for its control to be ready: a limit, never the success path. */
const CLICK_LIMIT_MS = 3000;
/** A link to a file, not a page. */
const FILE = /\.(pdf|png|jpe?g|gif|webp|avif|svg|ico|zip|json|xml|txt|webmanifest|mp4|webm|mp3)$/i;
const UNSAFE = /\b(delete|remove|sign out|log out|discard|reset|clear|erase)\b/i;

const TRIGGERS = '[aria-haspopup]:not([aria-haspopup="false"]), [aria-expanded], [aria-controls]';
const POPUPS = '[role="dialog"], [role="alertdialog"], [role="menu"], [role="listbox"]';
/** A box whose list is open: what its `aria-controls` names is a pop-up too. */
const EXPANDED_BOX = '[role="combobox"][aria-expanded="true"][aria-controls]';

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
   * localStorage entries (key to value, as the app writes them) that a device
   * which has used the app keeps: each page is probed a second time with
   * them in storage (pass 3). Every other load starts with these keys out;
   * anything else the app wrote because of them (another key, sessionStorage,
   * IndexedDB) is not undone, so an app that derives storage from them lists
   * those keys too.
   */
  saved?: Readonly<Record<string, string>>;
  /** pass 4, the panels, tabs and flows (panels.ts): on unless false, which only a test of another pass sets */
  panels?: boolean;
  /**
   * every page of every route, not MAX_PAGES_PER_ROUTE of the routes with a panel: for an app whose pages
   * differ (a page a game), at the price of a longer run and more shots
   */
  everyPage?: boolean;
}

/**
 * What to click on one of a route's other pages, by place in its triggers (`here`): `again`, the controls
 * that opened a panel on the first page, matched by name and, among namesakes, by order; and `added`, the
 * controls the first page lacks, but the unsafe and an alert's, and no more than PER_LOOK look-alikes, as
 * many as a first page's pop-up pass activates.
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

// What runs in the page is text, not a function: Stryker instruments a
// function's source, which the page cannot run (stryker.config.json).

/** Every link's address. */
const LINKS = `[...document.querySelectorAll('a[href]')].map((a) => a.href)`;

/**
 * The visible pop-ups in the page, in document order (so the last is the
 * innermost): the roles in POPUPS, and what an expanded box controls. A
 * closed one kept in the page is left out, so it never stands for the
 * innermost.
 */
const POPUP_LIST = `(() => {
  const all = new Set(document.querySelectorAll(${JSON.stringify(POPUPS)}));
  for (const box of document.querySelectorAll(${JSON.stringify(EXPANDED_BOX)}))
    for (const id of box.getAttribute('aria-controls').split(/\\s+/)) {
      const el = id ? document.getElementById(id) : null;
      if (el) all.add(el);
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
 * Where the innermost pop-up is, for a locator: a box's list by its id (no
 * role selector finds it), any other by its place among POPUPS's matches.
 */
const INNERMOST = `(() => {
  const list = ${POPUP_LIST};
  const top = list[list.length - 1];
  if (!top.matches(${JSON.stringify(POPUPS)})) return { id: top.id };
  return { nth: [...document.querySelectorAll(${JSON.stringify(POPUPS)})].indexOf(top) };
})()`;

/** The visible pop-ups, each as its role and name (a box's list with no role is a `list`). */
const OPEN_NOW = `${POPUP_LIST}
  .map((el) => {
    const labelled = el.getAttribute('aria-labelledby');
    const byId = labelled
      ? labelled.split(/\\s+/).map((id) => document.getElementById(id)?.textContent ?? '').join(' ')
      : '';
    const name = el.getAttribute('aria-label') || byId || el.querySelector('h1, h2, h3')?.textContent || '';
    return { role: el.getAttribute('role') || 'list', name: name.replace(/\\s+/g, ' ').trim() };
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

/**
 * Puts the saved entries in storage (`on`), or takes their keys out; true
 * when storage changed, so the page has to load again to read it.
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

/** Whether the app gives any saved data: none, or an empty set, is a first visit only. */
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
  const url = new URL(path, origin).href;
  await goto(page, url);
  // Storage is the origin's, so it is set from the page itself, and the page loaded again to read it.
  if (savesAny(seams) && ((await page.evaluate(storeExpression(seams.saved!, saved))) as boolean))
    await goto(page, url);
  await seams.ready?.(page);
}

/**
 * Replays a click path on a freshly loaded page.
 *
 * @param page the page
 * @param origin the app's origin
 * @param path where the path starts
 * @param steps the clicks
 * @param seams what the app needs before each load
 * @param saved load with `seams.saved` in storage (an offered key marked `saved`)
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
    if (step.kind) await panelStep(page, step);
    else await (await triggerLocator(page, step.scope, step.nth)).click({ timeout: CLICK_LIMIT_MS });
  }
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
      capped.push(`pages: stopped at ${MAX_PAGES}, ${path} and ${queue.length} more were not loaded`);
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
  let patterns = inferPatterns([...seen]);
  const offered: Offered[] = [];
  const known = new Set<string>();
  const add = (o: Offered) => {
    if (known.has(o.key)) return false;
    known.add(o.key);
    offered.push(o);
    return true;
  };
  const inert = new Map<string, Set<number>>();
  /** the body triggers of a page that the pop-up pass saw open nothing */
  const inertAt = (path: string): Set<number> => {
    if (!inert.has(path)) inert.set(path, new Set());
    return inert.get(path)!;
  };
  const sink = { skipped, capped, add, inertAt };
  const routes: { route: string; path: string }[] = [];
  const visit = async (route: string) => {
    const path = [...seen].find((p) => patternOf(p, patterns) === route) ?? route;
    routes.push({ route, path });
    add({ key: keyOf(route), route, path, open: [], steps: [] });
    await probe(page, origin, { ...startOf(route, path), saved: false }, seams, sink);
  };
  for (const route of patterns) await visit(route);
  if (seams.panels !== false) {
    const withPanels = new Set<string>();
    const found = new Set<string>();
    /** each route's first page's controls, and which of them opened a panel */
    const firsts = new Map<string, Parameters<typeof otherPageClicks>[0]>();
    const pass4 = async (route: string, path: string, base: Open[], only: Set<number>) => {
      const res = await panelPass(page, coreOf(page, origin, path, seams, add), {
        route,
        path,
        base,
        only,
      });
      if (res.found) withPanels.add(route);
      if (base.length === 0) firsts.set(route, { triggers: res.triggers, openers: res.openers });
      for (const l of res.links) found.add(l);
    };
    for (const { route, path } of routes) await pass4(route, path, [], inertAt(path));
    /** the pages pass 4 has looked at after their route's first */
    const looked = new Set<string>();
    // Pages linked only from inside a panel or a tab (a game's calculator, say) join the crawl, on whichever page
    // of a route they were found; the pages of their routes are looked at in their turn.
    for (let round = 0; round < PANEL_ROUNDS; round++) {
      const linked = [...found];
      found.clear();
      for (const path of linked) {
        try {
          await load(page, origin, path, seams);
          seen.add(path);
        } catch {
          // A link that is not a page: left out, as in pass 1.
        }
      }
      patterns = inferPatterns([...seen]);
      for (const route of patterns) {
        // Folding the new pages changed a route's name: the page already visited is not visited again.
        const first = [...seen].find((p) => patternOf(p, patterns) === route)!;
        if (routes.some((r) => r.path === first)) continue;
        await visit(route);
        const { path } = routes[routes.length - 1];
        await pass4(route, path, [], inertAt(path));
      }
      // A route with a panel is visited on its other pages too (with `everyPage`, every route is), each keyed
      // by what fills the route's parameters.
      for (const route of seams.everyPage ? routes.map((r) => r.route) : withPanels) {
        const first = routes.find((r) => r.route === route)!.path;
        const now = patternOf(first, patterns);
        const others = [...seen].filter((p) => patternOf(p, patterns) === now && p !== first);
        const limit = seams.everyPage ? others.length : MAX_PAGES_PER_ROUTE - 1;
        for (const path of others.slice(0, limit).filter((p) => !looked.has(p))) {
          looked.add(path);
          const base = [{ role: 'page', name: pageName(now, path) }];
          await replay(page, origin, path, [], seams);
          const { again, added } = otherPageClicks(firsts.get(route)!, await triggersOf(page, 'body'));
          // The added controls are probed as a first page's are, so pass 4 clicks only those that open no pop-up.
          // Their pop-ups are offered only with `everyPage`.
          const at = { ...startOf(route, path), open: base, saved: false };
          await probe(page, origin, at, seams, sink, { controls: new Set(added), offer: seams.everyPage === true });
          await pass4(route, path, base, new Set([...again, ...added.filter((i) => inertAt(path).has(i))]));
        }
      }
    }
    for (const route of seams.everyPage ? [] : withPanels) {
      const first = routes.find((r) => r.route === route)!.path;
      const now = patternOf(first, patterns);
      const pages = [...seen].filter((p) => patternOf(p, patterns) === now).length;
      if (pages > MAX_PAGES_PER_ROUTE) capped.push(`${route}: only ${MAX_PAGES_PER_ROUTE} of ${pages} pages visited`);
    }
  }
  // Pass 3, after the blank one, so a pop-up both reach is kept as a first visit's.
  if (savesAny(seams))
    for (const { route, path } of routes)
      await probe(page, origin, { ...startOf(route, path), saved: true }, seams, sink);
  // A route named when it had one page is named again when pages found later fold into its pattern: the keys follow.
  const named = new Map<string, Offered>();
  for (const o of offered) {
    const route = patternOf(o.path, patterns);
    const key = keyOf(route, o.open);
    named.set(key, { ...o, route, key });
  }
  // Two names that fold into one are one control.
  return { offered: [...named.values()], skipped: [...new Set(skipped)], capped: [...new Set(capped)] };
}

/** What fills a route's parameters in a path (`card-deck/spades` for `/rules/:param/:param`), which names the page. */
function pageName(route: string, path: string): string {
  const want = route.split('/').filter(Boolean);
  const got = path.split('/').filter(Boolean);
  return got.filter((_, i) => want[i].startsWith(':')).join('/');
}

/** What panels.ts takes from the crawl, for one page. */
function coreOf(page: Page, origin: string, path: string, seams: Seams, add: (o: Offered) => boolean): Core {
  return {
    replayTo: (steps) => replay(page, origin, path, steps, seams),
    triggers: () => triggersOf(page, 'body'),
    clickTrigger: async (nth) => (await triggerLocator(page, 'body', nth)).click({ timeout: CLICK_LIMIT_MS }),
    links: () => linksOf(page, origin),
    add,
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

async function probe(
  page: Page,
  origin: string,
  at: Frame,
  seams: Seams,
  sink: { skipped: string[]; capped: string[]; add: (o: Offered) => boolean; inertAt: (path: string) => Set<number> },
  /**
   * the only controls to activate on the page as loaded, and whether what they open is offered; without,
   * every control is, and a pop-up's own always are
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
      await (await triggerLocator(page, at.scope, nth)).click({ timeout: CLICK_LIMIT_MS });
    } catch {
      // Covered, off screen or not clickable: noted, and the page is put back as it was.
      sink.skipped.push(`${at.route}: "${t.name}" (could not be clicked)`);
      await replay(page, origin, at.path, at.steps, seams, at.saved);
      continue;
    }
    let opened = true;
    try {
      await page.waitForFunction(`(${OPEN_NOW}).length > ${before.length}`, undefined, {
        timeout: OPEN_LIMIT_MS,
      });
    } catch {
      opened = false;
    }
    if (!opened) {
      if (at.depth === 0) sink.inertAt(at.path).add(nth);
      // A control that opens nothing may still have changed the page (a toggle, a link): start again if it did.
      const now = await triggersOf(page, at.scope);
      if (now.map((n) => n.name).join('|') !== names) await replay(page, origin, at.path, at.steps, seams, at.saved);
      continue;
    }
    const now = await openNow(page);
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
    // With saved data, a pop-up a first visit found is looked inside again: a box in it may offer a list now.
    if (((only?.offer ?? true) && sink.add(found)) || at.saved) {
      await probe(page, origin, { ...at, open, steps, scope: 'popup', depth: at.depth + 1 }, seams, sink);
    }
    // What is open now is not the page we were probing: back to it.
    await replay(page, origin, at.path, at.steps, seams, at.saved);
  }
}
