import { describe, expect, it } from 'vitest';
import { crawl, onPages, otherPageClicks, replay } from './crawl.ts';

// crawl.ts's limits, written again here so that changing one is noticed.
const MAX_PAGES = 120;
const MAX_TRIGGERS = 60;
const PER_LOOK = 2;
const DEPTH = 2;
const OPEN_LIMIT_MS = 1500;
const CLICK_LIMIT_MS = 3000;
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
}
interface Site {
  [path: string]: {
    links?: string[];
    headers?: Record<string, string>;
    download?: boolean;
    triggers?: Trigger[];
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
  click(o: { timeout: number }): Promise<void>;
}

/** A page of an invented site: just enough of Playwright's surface for the crawl. */
function fake(
  site: Site,
  log: {
    gotos: string[];
    clicks: unknown[];
    timeouts: unknown[];
    options: unknown[];
    roots: string[];
    stores: unknown[];
  } = {
    gotos: [],
    clicks: [],
    timeouts: [],
    options: [],
    roots: [],
    stores: [],
  },
  storage = new Map<string, string>(),
) {
  let path = '/';
  let open: { role: string; name: string }[] = [];
  let live: Trigger[] = [];
  const state = () => site[path] ?? {};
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
    click: async (o: { timeout: number }) => {
      if (o.timeout !== CLICK_LIMIT_MS) throw new Error('a click with no limit');
      log.timeouts.push(o.timeout);
      const t = triggersIn(scope)[nth];
      log.clicks.push(t.name);
      if (t.stuck) throw new Error('not clickable');
      if (t.opens) open.push({ role: t.role ?? 'dialog', name: t.opens });
      if (t.becomes) live = t.becomes;
    },
  });
  const page: Page = {
    goto: async (url, options) => {
      log.options.push(options);
      path = new URL(url).pathname;
      log.gotos.push(path);
      if (site[path]?.download) return null;
      open = [];
      live = [...(state().triggers ?? []), ...(storage.size > 0 ? (state().savedTriggers ?? []) : [])];
      return { headers: () => state().headers ?? { 'content-type': 'text/html' } };
    },
    evaluate: async (expr) => {
      // The saved entries put in storage, or their keys taken out (crawl.ts's storeExpression).
      if (expr.includes('localStorage.setItem')) {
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
      }
      // Where the innermost pop-up is: a box's list (role group here) by its id, else by its place.
      if (expr.includes('top.id')) {
        const inner = open[open.length - 1];
        return inner.role === 'group' ? { id: inner.name } : { nth: open.length - 1 };
      }
      if (expr.includes('a[href]')) return (state().links ?? []).map((l) => new URL(l, 'http://app.test').href);
      if (expr.includes('inAlert')) {
        const scope = expr.includes('document.body') ? 'body' : 'popup';
        return triggersIn(scope).map((t) => ({
          name: t.name,
          inAlert: t.inAlert ?? false,
          sig: t.sig ?? t.name,
        }));
      }
      return [...open];
    },
    locator: (sel: string) =>
      sel === 'body'
        ? locator('body')
        : sel.startsWith('[id=')
          ? (log.roots.push(`id:${JSON.parse(sel.slice(4, -1))}`), locator('popup'))
          : { nth: (n: number) => (log.roots.push(`role:${n}`), locator('popup')) },
    waitForFunction: async (expr, _arg, o) => {
      log.timeouts.push(o.timeout);
      const count = Number(/> (\d+)$/.exec(expr)![1]);
      if (open.length > count) return true;
      throw new Error('timeout');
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
    expect(c.log.timeouts).toContain(OPEN_LIMIT_MS);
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
    const ready = async () => void seen.push([f.log.gotos.length, f.storage.has('app:names')]);
    await replay(f.page, 'http://app.test', '/', [], { saved: SAVED, ready }, true);
    expect(seen).toEqual([
      [1, false],
      [2, true],
    ]);
    // Nothing to change: one load, one wait.
    seen.length = 0;
    await replay(f.page, 'http://app.test', '/', [], { saved: SAVED, ready }, true);
    expect(seen).toEqual([[3, true]]);
  });

  it('replays a saved key with the data in, and a blank one with it out', async () => {
    const f = fake(SITE);
    await replay(f.page, 'http://app.test', '/', [], { saved: SAVED }, true);
    expect(f.storage.get('app:names')).toBe('["Ana"]');
    expect(f.log.gotos).toEqual(['/', '/']);
    await replay(f.page, 'http://app.test', '/', [], { saved: SAVED });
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

describe('otherPageClicks', () => {
  const t = (name: string, sig = name, inAlert = false) => ({ name, sig, inAlert });

  it('finds what opened something again by name and order among namesakes, wherever it now is', () => {
    const first = { triggers: [t('Menu'), t('More'), t('More')], openers: new Set([2]) };
    expect(otherPageClicks(first, [t('More'), t('Menu'), t('More')])).toEqual({ again: [2], added: [] });
    // A second Menu is one the first page lacks.
    expect(otherPageClicks(first, [t('Menu'), t('Menu')])).toEqual({ again: [], added: [1] });
  });

  it('clicks what the first page lacks, but not the unsafe, an alert’s, or a third look-alike', () => {
    const first = { triggers: [t('Menu')], openers: new Set<number>() };
    const here = [
      t('Menu'),
      t('Delete game'),
      t('Sure', 'sure', true),
      t('Row 1', 'row'),
      t('Row 2', 'row'),
      t('Row 3', 'row'),
      t('Checker'),
    ];
    expect(otherPageClicks(first, here)).toEqual({ again: [], added: [3, 4, 6] });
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
    const out = onPages(['a', 'b'], [1, 2, 3, 4], async (page, item) => {
      ran.push(item);
      if (page === 'a') throw boom;
    });
    // The page's own error, not one that onPages makes.
    await expect(out).rejects.toBe(boom);
    expect(ran).toEqual([1, 2]);
  });
});
