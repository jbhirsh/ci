import { describe, expect, it } from 'vitest';
import { crawl, onPages, otherPageClicks, replay } from './crawl.ts';
import { openNow } from './triggers.ts';

// crawl.ts's limits, written again here so that changing one is noticed.
const MAX_PAGES = 120;
const MAX_TRIGGERS = 60;
const PER_LOOK = 2;
const DEPTH = 2;
const CLICK_LIMIT_MS = 3000;
const HANDLED_LIMIT_MS = 30_000;
import type { Page } from './crawl.ts';

interface Trigger {
  name: string;
  sig?: string;
  inAlert?: boolean;
  /** the pop-up it opens, by name */
  opens?: string;
  /** its role (a dialog by default) */
  role?: string;
  /** the control cannot be clicked */
  stuck?: boolean;
  /** clicking it changes the page's triggers to these */
  becomes?: Trigger[];
  /** the panel it shows, by name */
  panel?: string;
  /** a second panel the same click shows */
  alsoPanel?: string;
}
/** A panel: its tabs, the first selected, and the links in it, by tab once one is selected. */
interface Panel {
  tabs?: string[];
  links?: string[];
  tabLinks?: Record<string, string[]>;
}
interface Site {
  [path: string]: {
    links?: string[];
    headers?: Record<string, string>;
    download?: boolean;
    triggers?: Trigger[];
    panels?: Record<string, Panel>;
    /** triggers inside the pop-up of this name */
    popups?: Record<string, Trigger[]>;
    /** triggers there only while storage holds something, after the page's load */
    savedTriggers?: Trigger[];
    /** triggers inside the pop-up of this name only while storage holds something */
    savedPopups?: Record<string, Trigger[]>;
  };
}

interface FakeLocator {
  locator(sel: string): FakeLocator | { last(): FakeLocator };
  nth(n: number): FakeLocator;
  click(o: { timeout: number; trial?: boolean }): Promise<void>;
}

/** A page of an invented site: just enough of Playwright's surface for the crawl. */
function fake(
  site: Site,
  log: {
    gotos: string[];
    clicks: unknown[];
    timeouts: unknown[];
    waits: unknown[];
    options: unknown[];
    roots: string[];
    stores: unknown[];
  } = {
    gotos: [],
    clicks: [],
    timeouts: [],
    waits: [],
    options: [],
    roots: [],
    stores: [],
  },
  storage = new Map<string, string>(),
) {
  let path = '/';
  let open: { role: string; name: string }[] = [];
  let live: Trigger[] = [];
  let shown: string[] = [];
  let tab = '';
  const state = () => site[path] ?? {};
  const panel = (at: number): Panel => state().panels?.[shown[at]] ?? {};
  /** the nth tab of the nth panel, however the locator got there */
  const tabLocator = (at = 0, nth = 0): object => ({
    locator: () => tabLocator(at, nth),
    nth: (n: number) => (shown.length > 1 ? tabLocator(n, nth) : tabLocator(at, n)),
    click: (o: { trial?: boolean; timeout?: number } = {}) => {
      log.timeouts.push(o.timeout);
      if (o.trial) return Promise.resolve();
      tab = panel(at).tabs![nth];
      log.clicks.push(tab);

      return Promise.resolve();
    },
  });
  const triggersIn = (scope: 'body' | 'popup') => {
    if (scope === 'body') return live;
    const name = open[open.length - 1]?.name;
    return [...(state().popups?.[name] ?? []), ...(storage.size > 0 ? (state().savedPopups?.[name] ?? []) : [])];
  };
  const locator = (scope: 'body' | 'popup', nth = 0): FakeLocator => ({
    locator: (sel: string) =>
      sel === 'body'
        ? locator('body')
        : sel.startsWith('[role="dialog"]')
          ? { last: () => (log.roots.push('last'), locator('popup')) }
          : locator(scope),
    nth: (n: number) => locator(scope, n),
    click: (o: { timeout: number; trial?: boolean }) => {
      // A trial finds the control clickable. A replayed control is known to be, so it waits longer.
      const limits = o.trial ? [CLICK_LIMIT_MS, HANDLED_LIMIT_MS] : [HANDLED_LIMIT_MS];
      if (!limits.includes(o.timeout)) return Promise.reject(new Error('a click with no limit'));
      log.timeouts.push(o.timeout);
      if (o.trial) return Promise.resolve();
      const t = triggersIn(scope)[nth];
      log.clicks.push(t.name);
      if (t.stuck) return Promise.reject(new Error('not clickable'));
      if (t.opens) open.push({ role: t.role ?? 'dialog', name: t.opens });
      if (t.becomes) live = t.becomes;
      if (t.panel) shown = t.alsoPanel ? [t.panel, t.alsoPanel] : [t.panel];

      return Promise.resolve();
    },
  });
  /** The saved entries put in storage, or their keys taken out (crawl.ts's storeExpression). */
  const stored = (expr: string) => {
    const on = expr.includes('if (true)');
    const json = /Object\.entries\((\{.*?\})\)/.exec(expr)![1];
    const entries = JSON.parse(json) as Record<string, string>;
    log.stores.push(on);
    let changed = false;
    for (const [k, v] of Object.entries(entries)) {
      if (on ? storage.get(k) === v : !storage.has(k)) continue;
      if (on) storage.set(k, v);
      else storage.delete(k);
      changed = true;
    }
    return changed;
  };
  const innermost = () => {
    const inner = open[open.length - 1];
    return inner.role === 'group' ? { id: inner.name } : { nth: open.length - 1 };
  };
  const linked = () => {
    const inPanels = shown.flatMap((_, at) => [...(panel(at).links ?? []), ...(panel(at).tabLinks?.[tab] ?? [])]);
    return [...(state().links ?? []), ...inPanels].map((l) => new URL(l, 'http://app.test').href);
  };
  const tabsOf = (expr: string) => {
    const tabs = panel(Number(/filter\(visible\)\[(\d+)\]/.exec(expr)![1])).tabs ?? [];
    return tabs.map((name) => ({ name, on: name === (tab || tabs[0]) }));
  };
  const triggersOf = (expr: string) =>
    triggersIn(expr.includes('document.body') ? 'body' : 'popup').map((t) => ({
      name: t.name,
      inAlert: t.inAlert ?? false,
      sig: t.sig ?? t.name,
    }));
  const page: Page = {
    goto: (url, options) => {
      log.options.push(options);
      path = new URL(url).pathname;
      log.gotos.push(path);
      if (site[path]?.download) return Promise.resolve(null);
      open = [];
      shown = [];
      tab = '';
      live = [...(state().triggers ?? []), ...(storage.size > 0 ? (state().savedTriggers ?? []) : [])];
      return Promise.resolve({ headers: () => state().headers ?? { 'content-type': 'text/html' } });
    },
    evaluate: (expr) => {
      if (expr.includes('localStorage.setItem')) return Promise.resolve(stored(expr));
      // Where the innermost pop-up is: a box's list (role group here) by its id, else by its place.
      if (expr.includes('top.id')) return Promise.resolve(innermost());
      if (expr.includes('a[href]')) return Promise.resolve(linked());
      if (expr.includes("el.getAttribute('aria-label').replace")) return Promise.resolve([...shown]);
      if (expr.includes("on: ['aria-selected'")) return Promise.resolve(tabsOf(expr));
      if (expr.includes('inAlert')) return Promise.resolve(triggersOf(expr));
      return Promise.resolve([...open]);
    },
    locator: (sel: string) =>
      sel === 'body'
        ? locator('body')
        : sel.startsWith('section[aria-label]')
          ? tabLocator()
          : sel.startsWith('[id=')
            ? (log.roots.push(`id:${JSON.parse(sel.slice(4, -1))}`), locator('popup'))
            : { nth: (n: number) => (log.roots.push(`role:${n}`), locator('popup')) },
    waitForFunction: (expr, _arg, o) => {
      log.waits.push(o.timeout);
      const count = Number(/> (\d+)$/.exec(expr)![1]);
      if (open.length > count) return Promise.resolve(true);
      return Promise.reject(new Error('timeout'));
    },
  } as Page;
  return { page, log, storage };
}

const run = (site: Site, saved?: Record<string, string>, storage?: Map<string, string>) => {
  const f = fake(site, undefined, storage);
  return crawl(f.page, 'http://app.test', { panels: false, ...(saved ? { saved } : {}) }).then((c) => ({ ...c, ...f }));
};
const keys = (c: { offered: { key: string }[] }) => c.offered.map((o) => o.key);

describe('crawl, links', () => {
  it('follows same-origin links once each, and never a file or another origin', async () => {
    const c = await run({
      '/': { links: ['/a', '/a', '/b.pdf', 'https://other.test/x', '/c?x=1#y'] },
      '/a': { links: ['/'] },
      '/c': {},
    });
    expect(keys(c)).toEqual(['/', '/a', '/c']);
    // Once to crawl it and once to probe it, never again for the second link.
    expect(c.log.gotos.filter((p) => p === '/a')).toHaveLength(2);
    expect(c.log.gotos).not.toContain('/b.pdf');
    expect(c.skipped).toEqual([]);
  });

  it('notes a download or a page that is not HTML, and goes on', async () => {
    const c = await run({
      '/': { links: ['/dl', '/json', '/attach', '/ok'] },
      '/dl': { download: true },
      '/json': { headers: { 'content-type': 'application/json' } },
      '/attach': {
        headers: { 'content-type': 'text/html', 'content-disposition': 'attachment; x' },
      },
      '/ok': {},
    });
    expect(c.skipped.sort()).toEqual(['/attach: a download', '/dl: a download', '/json: not a page']);
    expect(keys(c)).toEqual(['/', '/ok']);
  });

  it('takes a page with no content type for a page', async () => {
    const c = await run({ '/': { links: ['/x'] }, '/x': { headers: {} } });
    expect(keys(c)).toEqual(['/', '/x']);
  });

  it('stops at the page limit and says how many were left', async () => {
    const links = Array.from({ length: MAX_PAGES + 5 }, (_, i) => `/p${i}x`);
    const c = await run({ '/': { links }, ...Object.fromEntries(links.map((l) => [l, {}])) });
    expect(new Set(c.log.gotos).size).toBe(MAX_PAGES);
    expect(c.capped).toEqual([`pages: stopped at ${MAX_PAGES}, /p${MAX_PAGES - 1}x and 5 more were not loaded`]);
  });

  it('does not stop short of the limit', async () => {
    const links = Array.from({ length: MAX_PAGES - 1 }, (_, i) => `/p${i}x`);
    const c = await run({ '/': { links }, ...Object.fromEntries(links.map((l) => [l, {}])) });
    expect(c.capped).toEqual([]);
    expect(new Set(c.log.gotos.filter((p) => p.startsWith('/p'))).size).toBe(MAX_PAGES - 1);
  });

  it('shoots a parameter route once, at a real path', async () => {
    const c = await run({
      '/': { links: ['/g/a', '/g/b', '/g/c'] },
      '/g/a': {},
      '/g/b': {},
      '/g/c': {},
    });
    expect(c.offered.filter((o) => o.route === '/g/:param')).toEqual([
      { key: '/g/:param', route: '/g/:param', path: '/g/a', open: [], steps: [] },
    ]);
  });
});

describe('crawl, pop-ups', () => {
  it('offers a pop-up by role and name, and the one inside it, with how it was reached', async () => {
    const c = await run({
      '/': {
        triggers: [{ name: 'Add', opens: 'Add' }],
        popups: { Add: [{ name: 'Menu', opens: 'More' }] },
      },
    });
    expect(keys(c)).toEqual(['/', '/ › dialog:Add', '/ › dialog:Add › dialog:More']);
    expect(c.offered[1].steps).toEqual([{ scope: 'body', nth: 0, name: 'Add' }]);
    expect(c.offered[2].steps).toEqual([
      { scope: 'body', nth: 0, name: 'Add' },
      { scope: 'popup', nth: 0, name: 'Menu' },
    ]);
    expect(c.offered[2].open).toEqual([
      { role: 'dialog', name: 'Add' },
      { role: 'dialog', name: 'More' },
    ]);
    expect(c.log.timeouts).toContain(CLICK_LIMIT_MS);
    expect(new Set(c.log.waits)).toEqual(new Set([CLICK_LIMIT_MS]));
  });

  it('gives a replayed click the hang limit to be ready, pop-ups included', async () => {
    const f = fake({ '/': { triggers: [{ name: 'Add', opens: 'Add' }], popups: { Add: [{ name: 'Menu' }] } } });
    const steps = [
      { scope: 'body' as const, nth: 0, name: 'Add' },
      { scope: 'popup' as const, nth: 0, name: 'Menu' },
    ];
    await replay(f.page, 'http://app.test', '/', { steps, seams: {} });
    expect(f.log.timeouts).toEqual([HANDLED_LIMIT_MS, HANDLED_LIMIT_MS, HANDLED_LIMIT_MS, HANDLED_LIMIT_MS]);
    expect(f.log.waits).toEqual([HANDLED_LIMIT_MS]);
  });

  /** Replays one click on `Go`, recorded at `nth`, and says which of the page's controls it hit. */
  const replayedGo = async (names: string[], nth: number): Promise<string | undefined> => {
    const triggers = names.map((name, at) => ({ name, opens: `${name}@${at}` }));
    const f = fake({ '/': { triggers } });
    await replay(f.page, 'http://app.test', '/', { steps: [{ scope: 'body', nth, name: 'Go' }], seams: {} });
    return (await openNow(f.page))[0]?.name;
  };

  it('replays a click on the control of the recorded name, wherever it has moved', async () => {
    expect(await replayedGo(['Go', 'Ask'], 1)).toBe('Go@0');
    expect(await replayedGo(['x', 'x', 'Go'], 0)).toBe('Go@2');
  });

  it('takes the nearest of several controls with that name', async () => {
    const names = ['Go', 'x', 'x', 'Go', 'x', 'x', 'x', 'x', 'Go'];
    for (const [nth, at] of [
      [1, 0],
      [2, 3],
      [3, 3],
      [4, 3],
      [5, 3],
      [6, 8],
      [7, 8],
    ] as const)
      expect(await replayedGo(names, nth)).toBe(`Go@${at}`);
  });

  it('takes the recorded position when no control has that name', async () => {
    expect(await replayedGo(['x', 'y'], 1)).toBe('y@1');
  });

  /**
   * A page whose first control, a "+1", is there on some loads: the ones the list is read on.
   * Clicking it changes the controls, so the page is loaded again before the next click.
   */
  const losesOne = (opens: Partial<Trigger>, shows: (load: number) => boolean): Site => {
    let loads = 0;
    const kept: Trigger[] = [
      { name: 'Helper', ...opens },
      { name: 'Ask', opens: 'Ask' },
    ];
    return {
      '/': {
        panels: { Helper: {} },
        get triggers() {
          loads += 1;
          return shows(loads) ? [{ name: '+1', becomes: [] }, ...kept] : kept;
        },
      },
    };
  };

  it('records a pop-up’s click where the control is, when one before it has gone', async () => {
    const f = fake(losesOne({ opens: 'Helper' }, (load) => load === 2));
    const c = await crawl(f.page, 'http://app.test', { panels: false });
    expect(c.offered.find((o) => o.key.endsWith('Helper'))?.steps).toEqual([{ scope: 'body', nth: 0, name: 'Helper' }]);
  });

  it('records nothing under the name of a control that has gone', async () => {
    let loads = 0;
    const menu: Trigger = { name: 'Menu', opens: 'Menu' };
    const helper: Trigger = { name: 'Helper', opens: 'Helper' };
    const f = fake({
      '/': {
        // The "+1" is on the load the list is read on, after a control that opens something.
        get triggers() {
          loads += 1;
          return loads === 2 ? [menu, { name: '+1' }, helper] : [menu, helper];
        },
      },
    });
    const c = await crawl(f.page, 'http://app.test', { panels: false });
    const steps = c.offered.flatMap((o) => o.steps);
    expect(steps).toContainEqual({ scope: 'body', nth: 1, name: 'Helper' });
    expect(steps.map((s) => s.name)).not.toContain('+1');
    expect(c.skipped).toContain('/: "+1" (could not be clicked)');
  });

  it('records a panel’s click where the control is, too', async () => {
    // Loads 1 to 6 reach the panel pass's read of the list. Its click comes after a later load.
    const f = fake(losesOne({ panel: 'Helper' }, (load) => load <= 6));
    const c = await crawl(f.page, 'http://app.test', {});
    expect(c.offered.find((o) => o.key.endsWith('Helper'))?.steps).toEqual([{ scope: 'body', nth: 0, name: 'Helper' }]);
  });

  it('goes no deeper than the depth limit', async () => {
    const popups: Record<string, Trigger[]> = {};
    for (let i = 0; i < DEPTH + 2; i += 1) popups[`L${i}`] = [{ name: `go${i}`, opens: `L${i + 1}` }];
    const c = await run({ '/': { triggers: [{ name: 'go', opens: 'L0' }], popups } });
    expect(keys(c)).toHaveLength(1 + DEPTH);
  });

  it('never activates a destructive control or one in an alert dialog, and says so', async () => {
    const c = await run({
      '/': {
        triggers: [
          { name: 'Delete game', opens: 'Sure' },
          { name: 'Fine', inAlert: true, opens: 'Nope' },
          { name: 'Sign out' },
        ],
      },
    });
    expect(keys(c)).toEqual(['/']);
    expect(c.log.clicks).toEqual([]);
    expect(c.skipped).toEqual([
      '/: "Delete game" (a destructive name)',
      '/: "Fine" (inside an alert dialog)',
      '/: "Sign out" (a destructive name)',
    ]);
  });

  it('notes a control that cannot be clicked, and carries on with the next', async () => {
    const c = await run({
      '/': {
        triggers: [
          { name: 'Stuck', stuck: true },
          { name: 'Add', opens: 'Add' },
        ],
      },
    });
    expect(c.skipped).toEqual(['/: "Stuck" (could not be clicked)']);
    expect(keys(c)).toContain('/ › dialog:Add');
  });

  it('probes controls that look alike only PER_LOOK times', async () => {
    const triggers = Array.from({ length: PER_LOOK + 3 }, (_, i) => ({
      name: `Row ${i}`,
      sig: 'row',
    }));
    const c = await run({ '/': { triggers } });
    expect(c.log.clicks).toEqual(triggers.slice(0, PER_LOOK).map((t) => t.name));
  });

  it('stops at the control limit, and says so, when every control looks different', async () => {
    const triggers = Array.from({ length: MAX_TRIGGERS + 4 }, (_, i) => ({ name: `T${i}` }));
    const c = await run({ '/': { triggers } });
    expect(c.log.clicks).toHaveLength(MAX_TRIGGERS);
    expect(c.capped).toEqual([`/: stopped after ${MAX_TRIGGERS} controls`]);
  });

  it('does not stop short of the control limit', async () => {
    const triggers = Array.from({ length: MAX_TRIGGERS }, (_, i) => ({ name: `T${i}` }));
    const c = await run({ '/': { triggers } });
    expect(c.log.clicks).toHaveLength(MAX_TRIGGERS);
    expect(c.capped).toEqual([]);
  });

  it('puts the page back after a control that changed it without opening anything', async () => {
    const c = await run({
      '/': {
        triggers: [
          { name: 'Toggle', becomes: [{ name: 'Other' }, { name: 'Add', opens: 'Add' }] },
          { name: 'Add', opens: 'Add' },
        ],
      },
    });
    // The toggle changed the page's controls, so it was loaded again before the next click.
    expect(c.log.gotos.filter((p) => p === '/').length).toBeGreaterThanOrEqual(3);
    expect(keys(c)).toContain('/ › dialog:Add');
  });

  it('does not load again after a control that changed nothing', async () => {
    const c = await run({ '/': { triggers: [{ name: 'Same', becomes: [{ name: 'Same' }] }] } });
    expect(c.log.gotos).toEqual(['/', '/']);
  });

  it('counts a pop-up already open as not new', async () => {
    // Opening a second pop-up with the same name adds nothing to the list.
    const c = await run({
      '/': {
        triggers: [
          { name: 'A', opens: 'Same' },
          { name: 'B', opens: 'Same' },
        ],
      },
    });
    expect(keys(c)).toEqual(['/', '/ › dialog:Same']);
  });
});

describe('crawl, the details', () => {
  it('loads each page with the load event', async () => {
    const c = await run({ '/': { links: ['/a'] }, '/a': {} });
    expect(c.log.options.length).toBeGreaterThan(0);
    expect(c.log.options.every((o) => (o as { waitUntil: string }).waitUntil === 'load')).toBe(true);
  });

  it('probes what a pop-up opens only once, however many controls open it', async () => {
    const c = await run({
      '/': {
        triggers: [
          { name: 'A', opens: 'Same' },
          { name: 'B', opens: 'Same' },
        ],
        popups: { Same: [{ name: 'In' }] },
      },
    });
    expect(c.log.clicks.filter((n) => n === 'In')).toHaveLength(1);
  });

  it('tells a menu from a dialog of the same name', async () => {
    const c = await run({
      '/': {
        triggers: [{ name: 'Add', opens: 'Add' }],
        popups: { Add: [{ name: 'More', opens: 'Add', role: 'menu' }] },
      },
    });
    expect(keys(c)).toEqual(['/', '/ › dialog:Add', '/ › dialog:Add › menu:Add']);
  });

  it('starts again after a click that changed the controls, so the next one is the right one', async () => {
    const c = await run({
      '/': {
        triggers: [
          { name: 'Toggle', becomes: [{ name: 'Other' }] },
          { name: 'Add', opens: 'Add' },
        ],
      },
    });
    expect(c.skipped).toEqual([]);
    expect(keys(c)).toContain('/ › dialog:Add');
  });
});

describe('crawl, a box and its list', () => {
  it('looks inside a box’s list by its id, and inside a dialog by its role', async () => {
    const c = await run({
      '/': {
        triggers: [
          { name: 'Player name', opens: 'Recent players', role: 'group' },
          { name: 'Add', opens: 'Add' },
        ],
        popups: {
          'Recent players': [{ name: 'About Ana', opens: 'Ana' }],
          Add: [{ name: 'More', opens: 'More' }],
        },
      },
    });
    expect(keys(c)).toEqual([
      '/',
      '/ › group:Recent players',
      '/ › group:Recent players › dialog:Ana',
      '/ › dialog:Add',
      '/ › dialog:Add › dialog:More',
    ]);
    expect(c.log.roots).toContain('id:Recent players');
    expect(c.log.roots).toContain('role:0');
    expect(c.log.roots).not.toContain('id:Add');
  });
});

describe('crawl, saved data', () => {
  const SAVED = { 'app:names': '["Ana"]' };
  const SITE: Site = {
    '/': {
      links: ['/b'],
      triggers: [
        { name: 'Add', opens: 'Add' },
        { name: 'Delete all', opens: 'Sure' },
      ],
      savedTriggers: [{ name: 'Player name', opens: 'Recent players', role: 'group' }],
    },
    '/b': {},
  };

  it('probes each page again with the saved data, and keeps only what then opens, marked saved', async () => {
    const c = await run(SITE, SAVED);
    expect(keys(c)).toEqual(['/', '/ › dialog:Add', '/b', '/ › group:Recent players']);
    const list = c.offered.find((o) => o.key === '/ › group:Recent players')!;
    expect(list.saved).toBe(true);
    expect(list.steps).toEqual([{ scope: 'body', nth: 2, name: 'Player name' }]);
    // What a first visit reaches too stays a first visit's.
    expect(c.offered.filter((o) => o.saved === true)).toHaveLength(1);
    // The pass with the saved data comes last, and leaves it in storage.
    expect(c.log.stores.at(-1)).toBe(true);
    expect(c.storage.get('app:names')).toBe('["Ana"]');
    // A control both passes skip is named once.
    expect(c.skipped).toEqual(['/: "Delete all" (a destructive name)']);
  });

  it('loads the page again once storage changed, and not when it did not', async () => {
    const c = await run({ '/': {} }, SAVED);
    // Crawled blank, probed blank, then probed saved: loaded a second time only when the data went in.
    expect(c.log.gotos).toEqual(['/', '/', '/', '/']);
    expect(c.log.stores).toEqual([false, false, true]);
  });

  it('takes the saved keys out before a blank load, and loads again', async () => {
    const storage = new Map([['app:names', '["Ana"]']]);
    const c = await run({ '/': {} }, SAVED, storage);
    // Loaded again once the key went out, then the blank probe found it gone (no second reload).
    expect(c.log.gotos).toEqual(['/', '/', '/', '/', '/']);
    expect(c.log.stores).toEqual([false, false, true]);
    expect(c.offered.every((o) => o.saved === undefined)).toBe(true);
  });

  it('waits for the page to be ready before it stores the entries and loads it again', async () => {
    const f = fake(SITE);
    const seen: [number, boolean][] = [];
    // At each `ready`: how many loads there had been, and whether the entry was stored.
    const ready = () => Promise.resolve(void seen.push([f.log.gotos.length, f.storage.has('app:names')]));
    await replay(f.page, 'http://app.test', '/', { steps: [], seams: { saved: SAVED, ready }, saved: true });
    expect(seen).toEqual([
      [1, false],
      [2, true],
    ]);
    // Nothing to change: one load, one wait.
    seen.length = 0;
    await replay(f.page, 'http://app.test', '/', { steps: [], seams: { saved: SAVED, ready }, saved: true });
    expect(seen).toEqual([[3, true]]);
  });

  it('replays a saved key with the data in, and a blank one with it out', async () => {
    const f = fake(SITE);
    await replay(f.page, 'http://app.test', '/', { steps: [], seams: { saved: SAVED }, saved: true });
    expect(f.storage.get('app:names')).toBe('["Ana"]');
    expect(f.log.gotos).toEqual(['/', '/']);
    await replay(f.page, 'http://app.test', '/', { steps: [], seams: { saved: SAVED } });
    expect(f.storage.has('app:names')).toBe(false);
    expect(f.log.gotos).toEqual(['/', '/', '/', '/']);
  });

  it('looks inside a pop-up a first visit found again, for a box it offers only then', async () => {
    const c = await run(
      {
        '/': {
          triggers: [{ name: 'Log a play', opens: 'Log' }],
          savedPopups: { Log: [{ name: 'Player name', opens: 'Recent players', role: 'group' }] },
        },
      },
      SAVED,
    );
    expect(keys(c)).toEqual(['/', '/ › dialog:Log', '/ › dialog:Log › group:Recent players']);
    expect(c.offered.map((o) => o.saved)).toEqual([undefined, undefined, true]);
  });

  it('takes an empty set of saved data for none', async () => {
    const c = await run(SITE, {});
    expect(c.log.stores).toEqual([]);
    expect(c.offered.some((o) => o.saved)).toBe(false);
  });

  it('never touches storage, nor probes again, when the app saves nothing', async () => {
    const storage = new Map([['app:names', '["Ana"]']]);
    const c = await run(SITE, undefined, storage);
    expect(c.log.stores).toEqual([]);
    expect(storage.get('app:names')).toBe('["Ana"]');
    // Each page crawled once and probed once; nothing marked saved.
    expect(c.offered.some((o) => o.saved)).toBe(false);
    expect(c.log.gotos.filter((p) => p === '/b')).toHaveLength(2);
  });
});

describe('crawl, painting', () => {
  it('stops each load painting before the app’s ready, and leaves a replay of its own painted', async () => {
    const f = fake({ '/': {} });
    const calls: string[] = [];
    const evaluate = f.page.evaluate.bind(f.page);
    f.page.evaluate = async (expr) => {
      if (expr.includes('opacity: 0')) calls.push('unpaint');
      return evaluate(expr);
    };
    const ready = () => Promise.resolve(void calls.push('ready'));
    await crawl(f.page, 'http://app.test', { panels: false, ready });
    expect(calls.length).toBeGreaterThan(0);
    expect(calls.join()).toBe(calls.map((_, i) => (i % 2 ? 'ready' : 'unpaint')).join());
    calls.length = 0;
    await replay(f.page, 'http://app.test', '/', { steps: [], seams: { ready } });
    expect(calls).toEqual(['ready']);
  });
});

describe('crawl, on several pages', () => {
  const crawlOn = async (count: number, site: Site, saved?: Record<string, string>) => {
    const fakes = Array.from({ length: count }, () => fake(site));
    const found = await crawl(fakes[0].page, 'http://app.test', {
      panels: false,
      saved,
      more: fakes.slice(1).map((f) => f.page),
    });
    return { found, fakes };
  };

  it('finds what one page finds, in the same order, with saved data probed beside the first visit', async () => {
    const site: Site = {
      '/': { links: ['/a', '/dl', '/b', '/c', '/d'], triggers: [{ name: 'Filters', opens: 'Filters' }] },
      '/a': {
        links: ['/e', '/dl'],
        triggers: [{ name: 'Stuck', stuck: true }],
        savedTriggers: [{ name: 'Names', opens: 'Recent players' }],
      },
      '/b': { triggers: [{ name: 'Delete' }, { name: 'About', opens: 'About' }] },
      '/c': { savedTriggers: [{ name: 'Log', opens: 'Log' }] },
      '/d': {},
      '/e': {},
      '/dl': { download: true },
    };
    const saved = { names: '["Priya"]' };
    const one = await crawlOn(1, site, saved);
    const three = await crawlOn(3, site, saved);
    expect(three.found).toEqual(one.found);
    // A pop-up both reach stays a first visit's.
    expect(three.found.offered.filter((o) => o.saved).map((o) => o.key)).toEqual([
      '/a › dialog:Recent players',
      '/c › dialog:Log',
    ]);
  });

  it('probes every route blank before any with saved data', async () => {
    const { fakes } = await crawlOn(1, { '/': { links: ['/b', '/c'] }, '/b': {}, '/c': {} }, { names: '["Priya"]' });
    const { stores } = fakes[0].log;
    expect(stores).toContain(true);
    expect(stores.slice(stores.indexOf(true))).not.toContain(false);
  });

  it('stops at the page limit, with the message one page gives', async () => {
    const links = Array.from({ length: MAX_PAGES + 5 }, (_, i) => `/p${i}x`);
    const site = { '/': { links }, ...Object.fromEntries(links.map((l) => [l, {}])) };
    const three = await crawlOn(3, site);
    expect(three.found.capped).toEqual([
      `pages: stopped at ${MAX_PAGES}, /p${MAX_PAGES - 1}x and 5 more were not loaded`,
    ]);
    expect(keys(three.found)).toEqual(['/', ...links.slice(0, MAX_PAGES - 1)].sort());
    expect(new Set(three.fakes.flatMap((f) => f.log.gotos)).size).toBe(MAX_PAGES);
  });
});

describe('otherPageClicks', () => {
  const t = (name: string, sig = name, inAlert = false) => ({ name, sig, inAlert });

  it('finds what opened something again by name and order among namesakes, wherever it now is', () => {
    const first = { triggers: [t('Menu'), t('More'), t('More')], openers: new Set(['["More",1]']) };
    expect(otherPageClicks(first, [t('More'), t('Menu'), t('More')])).toEqual({
      again: ['["More",1]'],
      added: [],
    });
    // A second Menu is one the first page lacks.
    expect(otherPageClicks(first, [t('Menu'), t('Menu')])).toEqual({ again: [], added: ['["Menu",1]'] });
  });

  it('clicks what the first page lacks, but not the unsafe, an alert’s, or a third look-alike', () => {
    const first = { triggers: [t('Menu')], openers: new Set<string>() };
    const here = [
      t('Menu'),
      t('Delete game'),
      t('Sure', 'sure', true),
      t('Row 1', 'row'),
      t('Row 2', 'row'),
      t('Row 3', 'row'),
      t('Checker'),
    ];
    expect(otherPageClicks(first, here)).toEqual({
      again: [],
      added: ['["Row 1",0]', '["Row 2",0]', '["Checker",0]'],
    });
  });
});

describe('onPages', () => {
  it('runs one item at a time on each page, and returns results in the items’ order', async () => {
    const done = new Map<number, () => void>();
    const busy: string[] = [];
    const out = onPages(['a', 'b'], [1, 2, 3], (page, item) => {
      busy.push(`${page}${item}`);
      return new Promise<string>((resolve) => done.set(item, () => resolve(`r${item}`)));
    });
    expect(busy).toEqual(['a1', 'b2']);
    done.get(2)!();
    await Promise.resolve();
    await Promise.resolve();
    expect(busy).toEqual(['a1', 'b2', 'b3']);
    done.get(3)!();
    done.get(1)!();
    await expect(out).resolves.toEqual(['r1', 'r2', 'r3']);
  });

  it('stops taking items once one throws, after those in hand have ended', async () => {
    const ran: number[] = [];
    const boom = new Error('boom');
    const out = onPages(['a', 'b'], [1, 2, 3, 4], (page, item) => {
      ran.push(item);
      if (page === 'a') return Promise.reject(boom);

      return Promise.resolve();
    });
    // The page's own error, not one that onPages makes.
    await expect(out).rejects.toBe(boom);
    expect(ran).toEqual([1, 2]);
  });
});

/** What pass 4 finds on a whole site: which pages it visits, and what it clicks on them. */
describe('crawl, panels', () => {
  const crawlWith = async (site: Site, seams: { panels?: boolean; everyPage?: boolean } = {}) => {
    const f = fake(site);
    const found = await crawl(f.page, 'http://app.test', seams);
    const clicked = (name: string) => f.log.clicks.filter((c) => c === name).length;
    return { ...found, ...f, keys: keys(found).sort(), clicked };
  };
  const under = (found: { keys: string[] }, start: string) => found.keys.filter((k) => k.startsWith(start));
  /** a page with a button that shows one named panel, as the pages of a game do */
  const withPanel = (name: string, inner: Panel = {}) => ({
    triggers: [{ name: 'Open', panel: name }],
    panels: { [name]: inner },
  });
  const games = (n: number) => Array.from({ length: n }, (_, i) => i + 1);

  it('visits a route’s other pages with the first page’s openers, whichever page lacks a control', async () => {
    const found = await crawlWith({
      '/': { links: ['/h/1', '/h/2', '/h/3'] },
      '/h/1': withPanel('Panel', { tabs: ['One', 'Two'] }),
      '/h/2': {},
      '/h/3': withPanel('Panel'),
    });
    expect(under(found, '/h/:id')).toEqual([
      '/h/:id',
      '/h/:id › page:3 › region:Panel',
      '/h/:id › region:Panel',
      '/h/:id › region:Panel › tab:Two',
    ]);
  });

  it('finds a page’s panels though another control comes and goes between its loads', async () => {
    const open = { name: 'Open', panel: 'Panel' };
    const more = { name: '1 more: Deduction' };
    // The keyword row that folded on some loads and not on others, on a route's first page and another.
    const flickers = (first: boolean) => {
      let folded = first;
      return {
        get triggers() {
          folded = !folded;
          return folded ? [more, open] : [open];
        },
        panels: { Panel: {} },
      };
    };
    for (const first of [true, false]) {
      const other = await crawlWith({
        '/': { links: ['/h/1', '/h/2'] },
        '/h/1': withPanel('Panel'),
        '/h/2': flickers(first),
      });
      expect(under(other, '/h/:id')).toContain('/h/:id › page:2 › region:Panel');
      const only = await crawlWith({ '/': { links: ['/h'] }, '/h': flickers(first) });
      expect(under(only, '/h')).toContain('/h › region:Panel');
    }
  });

  it('notes a control on a route’s other page that a later load lacks', async () => {
    let loads = 0;
    const found = await crawlWith({
      '/': { links: ['/h/1', '/h/2'] },
      '/h/1': withPanel('Panel'),
      '/h/2': {
        get triggers() {
          const open = { name: 'Open', panel: 'Panel' };
          // There on the loads that compare it with the first page, gone on the one that would click it.
          return ++loads === 2 ? [open, { name: 'Extra' }] : [open];
        },
        panels: { Panel: {} },
      },
    });
    expect(found.skipped).toContain('/h/:id: "Extra" (not there on every load)');
    expect(found.skipped.filter((s) => s.includes('not there'))).toHaveLength(1);
  });

  it('keeps a pop-up’s control that opens nothing apart from the page’s of the same name', async () => {
    const found = await crawlWith({
      '/': {
        triggers: [{ name: 'Add', opens: 'Add', panel: 'Panel' }],
        panels: { Panel: {} },
        popups: { Add: [{ name: 'Add' }] },
      },
    });
    // The page's own Add opened a pop-up, so pass 4 leaves it, and never sees the panel beside it.
    expect(found.keys).toEqual(['/', '/ › dialog:Add']);
  });

  it('replays a tab by its panel, after the click that shows it', async () => {
    const f = fake({ '/h': withPanel('Panel', { tabs: ['One', 'Two'] }) });
    await replay(f.page, 'http://app.test', '/h', {
      steps: [
        { scope: 'body', nth: 0, name: 'Open' },
        { scope: 'body', nth: 1, name: 'Two', kind: 'tab', panelAt: 0 },
      ],
      seams: {},
    });
    expect(f.log.clicks).toEqual(['Open', 'Two']);
    // The tab was clicked before too, so its click waits as long as the first.
    expect(new Set(f.log.timeouts)).toEqual(new Set([HANDLED_LIMIT_MS]));
  });

  it('puts the page back after her switch, before it reads a second panel', async () => {
    const f = fake({
      '/': { links: ['/h'] },
      '/h': { triggers: [{ name: 'Open', panel: 'One', alsoPanel: 'Two' }], panels: { One: {}, Two: {} } },
    });
    const goto = f.page.goto.bind(f.page);
    const evaluate = f.page.evaluate.bind(f.page);
    let switched = false;
    let readAsOwner = 0;
    f.page.goto = async (...args: Parameters<typeof goto>) => ((switched = false), goto(...args));
    f.page.evaluate = async (expr: string) => {
      // Her screen as read: nothing of hers is on it.
      if (expr.includes('data-crawl')) return { open: [], controls: [], headings: [], shape: '' };
      if (switched && expr.includes('a[href]')) readAsOwner++;
      return evaluate(expr);
    };
    const owner = { switch: () => Promise.resolve(void (switched = true)), settled: () => Promise.resolve(undefined) };
    const found = await crawl(f.page, 'http://app.test', { owner });
    expect(keys(found)).toContain('/h › region:Two');
    expect(readAsOwner).toBe(0);
  });

  it('takes the pages linked inside a panel, and leaves out a link that is a download', async () => {
    const found = await crawlWith({
      '/': { links: ['/h/1'] },
      '/h/1': withPanel('Panel', { links: ['/item/9', '/download'] }),
      '/item/9': {},
      '/download': { download: true },
    });
    expect(found.keys).toContain('/item/:id');
    expect(found.keys.join('\n')).not.toContain('download');
  });

  it('clicks only what the pop-up pass saw open nothing, once a page', async () => {
    const site: Site = {
      '/': { links: ['/noop', '/popup', '/shift', '/item/1'] },
      '/noop': { triggers: [{ name: 'Noop' }] },
      // A control that opens a pop-up with an inert control in it: neither is pass 4's to click.
      '/popup': { triggers: [{ name: 'Popup', opens: 'Pop' }], popups: { Pop: [{ name: 'Inner' }] } },
      // Clicking A puts a new button before B: B is where it was only on a page put back.
      '/shift': { triggers: [{ name: 'A', becomes: [{ name: 'A' }, { name: 'C' }, { name: 'B' }] }, { name: 'B' }] },
      // A route whose other pages are found only inside its panel and its tab.
      '/item/1': {
        triggers: [{ name: 'Open', panel: 'Item' }, { name: 'Idle' }],
        panels: { Item: { tabs: ['Now', 'More'], links: ['/item/2'], tabLinks: { More: ['/item/3'] } } },
      },
      '/item/2': withPanel('Item'),
      '/item/3': withPanel('Item'),
    };
    const on = await crawlWith(site);
    const off = await crawlWith(site, { panels: false });
    const extra = ['Noop', 'Popup', 'Inner', 'A', 'B', 'C', 'Idle'].map((n) => on.clicked(n) - off.clicked(n));
    expect(extra).toEqual([1, 0, 0, 1, 1, 0, 1]);
    expect(under(on, '/item')).toEqual([
      '/item/:id',
      '/item/:id › page:2 › region:Item',
      '/item/:id › page:3 › region:Item',
      '/item/:id › region:Item',
      '/item/:id › region:Item › tab:More',
    ]);
  });

  it('names a route by its pattern when its pages are found in different rounds', async () => {
    const tool = withPanel('Tool');
    const found = await crawlWith({
      '/': { links: ['/g/1', '/g/2', '/g/3'] },
      // One calculator is found a round before the others, and a pattern needs three.
      '/g/1': withPanel('Game', { links: ['/calc/alpha'] }),
      '/g/2': withPanel('Game', { links: ['/calc/beta'] }),
      '/g/3': withPanel('Game', { links: ['/calc/gamma'] }),
      '/calc/alpha': tool,
      '/calc/beta': tool,
      '/calc/gamma': tool,
    });
    expect(under(found, '/calc')).toEqual([
      '/calc/:param',
      '/calc/:param › page:beta › region:Tool',
      '/calc/:param › page:gamma › region:Tool',
      '/calc/:param › region:Tool',
    ]);
  });

  it('visits twelve pages of a route with a panel and says so, and says nothing of a route with none', async () => {
    const site: Site = {
      '/': {
        links: [
          ...games(13).map((n) => `/g/${n}`),
          ...games(13).map((n) => `/plain/${n}`),
          ...games(12).map((n) => `/full/${n}`),
          '/few/1',
        ],
      },
      '/few/1': withPanel('Few'),
    };
    // Exactly twelve pages are all visited, and so are fewer: neither is capped.
    for (const n of games(12)) site[`/full/${n}`] = withPanel('Full');
    for (const n of games(13)) {
      site[`/g/${n}`] = withPanel('Game');
      site[`/plain/${n}`] = {};
    }
    const found = await crawlWith(site);
    expect(found.capped).toEqual(['/g/:id: only 12 of 13 pages visited']);
    // Each page it looked inside is listed, found something or not, and the one past the limit isn't.
    expect(found.looked).toContain('/plain/1');
    expect(found.looked).toContain('/g/12');
    expect(found.looked).not.toContain('/g/13');
    expect(under(found, '/g/')).toHaveLength(1 + 1 + 11);
    expect(found.keys).toContain('/g/:id › page:12 › region:Game');
    expect(found.keys).not.toContain('/g/:id › page:13 › region:Game');
  });

  it('takes the pages linked from a route’s other pages too, and follows them three rounds deep', async () => {
    const site: Site = {
      '/': { links: ['/g/1', '/g/2', '/g/3', '/a/1'] },
      // Only the second and third games link to a calculator, so the first page cannot have found them.
      '/g/1': withPanel('Game'),
      '/g/2': withPanel('Game', { links: ['/calc/2'] }),
      '/g/3': withPanel('Game', { links: ['/calc/3'] }),
      '/calc/2': withPanel('Calc'),
      '/calc/3': withPanel('Calc'),
      '/download': { download: true },
    };
    // A chain: page 5 is found only on page 4's turn, one round too late. Each panel's tab counts clicks, so a
    // twice-visited page shows. The first links a download, tried once, not every round.
    for (const n of games(5))
      site[`/a/${n}`] = withPanel('Next', {
        tabs: ['Now', 'Later'],
        links: [`/a/${n + 1}`, ...(n === 1 ? ['/download'] : [])],
      });
    const found = await crawlWith(site);
    expect(under(found, '/calc')).toEqual(['/calc/:id', '/calc/:id › page:3 › region:Calc', '/calc/:id › region:Calc']);
    expect(under(found, '/a/')).toEqual([
      '/a/:id',
      '/a/:id › page:2 › region:Next',
      '/a/:id › page:2 › region:Next › tab:Later',
      '/a/:id › page:3 › region:Next',
      '/a/:id › page:3 › region:Next › tab:Later',
      '/a/:id › page:4 › region:Next',
      '/a/:id › page:4 › region:Next › tab:Later',
      '/a/:id › region:Next',
      '/a/:id › region:Next › tab:Later',
    ]);
    expect(found.clicked('Later')).toBe(4);
    expect(found.log.gotos.filter((p) => p === '/download')).toHaveLength(1);
  });

  it('finds the first page’s control again by name on a page that puts another before it, and clicks the new one', async () => {
    const tool = (name: string) => ({ name, panel: name });
    const panels = { Rules: {}, Checker: {} };
    const found = await crawlWith({
      '/': { links: ['/g/1', '/g/2'] },
      '/g/1': { triggers: [tool('Rules')], panels },
      '/g/2': { triggers: [tool('Checker'), tool('Rules')], panels },
    });
    expect(under(found, '/g/:id')).toEqual([
      '/g/:id',
      '/g/:id › page:2 › region:Checker',
      '/g/:id › page:2 › region:Rules',
      '/g/:id › region:Rules',
    ]);
  });

  it('with everyPage, looks at every page: past twelve, on a route whose first page has nothing, pop-ups too', async () => {
    const site: Site = {
      '/': { links: [...games(14).map((i) => `/g/${i}`), '/q/1', '/q/2', '/q/3'] },
      // A route whose first page opens nothing: only everyPage looks at its other pages.
      '/q/1': {},
      '/q/2': { triggers: [{ name: 'Help', opens: 'Help' }] },
      '/q/3': {},
    };
    for (const i of games(14)) site[`/g/${i}`] = withPanel('Panel');
    const some = await crawlWith(site);
    expect(under(some, '/g/:id › page:')).toHaveLength(11);
    expect(some.capped).toEqual(['/g/:id: only 12 of 14 pages visited']);
    expect(under(some, '/q/')).toEqual(['/q/:id']);
    expect(some.keys.filter((k) => /^\/g\/:id › page:\d+$/.test(k))).toEqual([]);
    const every = await crawlWith(site, { everyPage: true });
    // Each of the thirteen other pages itself, and its panel.
    expect(every.keys.filter((k) => /^\/g\/:id › page:\d+$/.test(k))).toHaveLength(13);
    expect(every.keys.filter((k) => /^\/g\/:id › page:\d+ › region:Panel$/.test(k))).toHaveLength(13);
    expect(every.capped).toEqual([]);
    // A later page that opens nothing is still shot.
    expect(under(every, '/q/')).toEqual([
      '/q/:id',
      '/q/:id › page:2',
      '/q/:id › page:2 › dialog:Help',
      '/q/:id › page:3',
    ]);
    // A page is shot as it loads, with nothing clicked.
    expect(every.offered.find((o) => o.key === '/q/:id › page:2')!.steps).toEqual([]);
  });

  it('compares every other page with the first, and clicks a new pop-up control once, offering it only with everyPage', async () => {
    const site: Site = {
      '/': { links: ['/m/1', '/m/2', '/m/3'] },
      '/m/1': withPanel('Rules'),
      // A control of the same name that opens nothing, and a pop-up the first page has no control for.
      '/m/2': { triggers: [{ name: 'Open' }, { name: 'Help', opens: 'Help' }] },
      '/m/3': withPanel('Rules'),
    };
    const some = await crawlWith(site);
    expect(under(some, '/m/')).toEqual(['/m/:id', '/m/:id › page:3 › region:Rules', '/m/:id › region:Rules']);
    expect(some.clicked('Help')).toBe(1);
    const every = await crawlWith(site, { everyPage: true });
    expect(every.keys).toContain('/m/:id › page:2 › dialog:Help');
    // Once to see what it opens, and once again to look inside the pop-up.
    expect(every.clicked('Help')).toBe(2);
    expect(every.offered.filter((o) => o.saved)).toEqual([]);
  });
});
