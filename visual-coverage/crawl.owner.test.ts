import { describe, expect, it } from 'vitest';
import { crawl, replay } from './crawl.ts';
import type { Page } from './crawl.ts';
import type { Owner } from './owner.ts';

interface Site {
  [path: string]: {
    links?: string[];
    /** controls that open a pop-up of their name */
    opens?: string[];
    /** controls only the owner has there */
    hers?: { name: string; href?: string; opens?: string }[];
  };
}

/** An invented app: enough of Playwright's page for the crawl and the owner's part of it. */
function fake(site: Site) {
  let path = '/';
  let open: string[] = [];
  let owner = false;
  let before = -1;
  const switched: string[] = [];
  const control = (name: string, href = '') => ({
    name,
    kind: 'BUTTON||',
    sig: name,
    presses: href === '',
    mode: false,
    href,
  });
  const screen = () => {
    const controls = [
      ...(site[path]?.opens ?? []).map((name) => control(name)),
      ...(owner ? (site[path]?.hers ?? []).map((c) => control(c.name, c.href)) : []),
    ];
    return { open: open.map((name) => ({ role: 'dialog', name })), controls, headings: [], shape: '' };
  };
  const triggers = () => (open.length ? [] : (site[path]?.opens ?? []).map((name) => ({ name, sig: name })));
  const trigger = (nth: number) => ({
    click: (o: { trial?: boolean }) => Promise.resolve(void (o.trial || open.push(triggers()[nth].name))),
  });
  const body = { locator: () => body, nth: trigger };
  /** her control at `nth` of the screen's, which opens what it names, if anything */
  const herClick = (nth: number) => ({
    click: (o: { trial?: boolean }) => {
      if (o.trial) return Promise.resolve();
      const opens = [
        ...(site[path]?.opens ?? []).map(() => undefined),
        ...(site[path]?.hers ?? []).map((c) => c.opens),
      ];
      if (opens[nth]) open.push(opens[nth]);

      return Promise.resolve();
    },
  });
  const page = {
    goto: (url: string) => {
      path = new URL(url).pathname;
      open = [];
      owner = false;
      return Promise.resolve({ headers: () => ({ 'content-type': 'text/html' }) });
    },
    evaluate: (expr: string) => {
      if (expr.startsWith('(window.__before = ')) return Promise.resolve((before = open.length));
      if (expr.endsWith('!== window.__before')) return Promise.resolve(open.length !== before);
      if (expr.startsWith('location.pathname === ')) return Promise.resolve(undefined);
      if (expr.includes('data-crawl')) return Promise.resolve(screen());
      if (expr.includes('localStorage.setItem')) return Promise.resolve(false);
      if (expr.includes('inAlert')) return Promise.resolve(triggers());
      if (expr.includes('a[href]'))
        return Promise.resolve((site[path]?.links ?? []).map((l) => new URL(l, 'http://app.test').href));
      return Promise.resolve(open.map((name) => ({ role: 'dialog', name })));
    },
    locator: (sel: string) =>
      sel.startsWith('[data-crawl') ? { nth: () => herClick(Number(/\d+/.exec(sel)![0])) } : body,
    // A pop-up's own controls wait for it to be there, and a replayed owner click for its change.
    waitForFunction: () => Promise.resolve(true),
  } as unknown as Page;
  const hers: Owner = {
    switch: () => {
      switched.push([path, ...open].join(' '));
      owner = true;

      return Promise.resolve();
    },
    settled: () => Promise.resolve(undefined),
  };
  return { page, hers, switched };
}

describe('crawl, with an owner', () => {
  const site: Site = {
    '/': {
      links: ['/a', '/b'],
      opens: ['S'],
      hers: [
        { name: 'Mine', href: '/mine' },
        { name: 'B', href: '/b' },
      ],
    },
    '/b': {},
    '/a': { hers: [{ name: 'Home', href: '/' }] },
    '/mine': {},
  };

  it('switches each pop-up and then each page it opens, never a saved-data one', async () => {
    const f = fake(site);
    await crawl(f.page, 'http://app.test', { panels: false, saved: { k: 'v' }, owner: f.hers });
    // The visitor's looks, in order; then her pass reopens her own screens.
    expect(f.switched.slice(0, 3)).toEqual(['/ S', '/', '/a']);
    expect(f.switched.filter((s) => s === '/ S')).toHaveLength(2);
  });

  it('opens a page only she is linked to, and not again one the visitor has', async () => {
    const f = fake(site);
    const found = await crawl(f.page, 'http://app.test', { panels: false, owner: f.hers });
    const keys = found.offered.map((o) => o.key);
    expect(keys).toContain('/mine › as:owner');
    expect(keys).toContain('/a › as:owner');
    // A page the visitor has, with nothing of hers, is no screen of hers.
    expect(keys).not.toContain('/b › as:owner');
    expect(keys.filter((k) => k === '/ › as:owner')).toHaveLength(1);
  });

  it('switches a pop-up once, however many controls open it', async () => {
    const f = fake({ '/': { opens: ['S', 'S'] } });
    await crawl(f.page, 'http://app.test', { panels: false, owner: f.hers });
    // The visitor's look, then her pass is given no leads: nothing is hers.
    expect(f.switched).toEqual(['/ S', '/']);
  });

  it('keeps crawling when a switch fails, and says which screen it cost', async () => {
    const f = fake(site);
    const hers: Owner = {
      switch: async () => Promise.reject(new Error('no session\nmore')),
      settled: (page) => f.hers.settled(page),
    };
    const found = await crawl(f.page, 'http://app.test', { panels: false, owner: hers });
    expect(found.offered.map((o) => o.key)).toEqual(['/', '/ › dialog:S', '/a', '/b']);
    expect(found.skipped).toEqual([
      '/ › dialog:S as the owner: Error: no session',
      '/ as the owner: Error: no session',
      '/a as the owner: Error: no session',
      '/b as the owner: Error: no session',
    ]);
  });

  it('switches nothing for an app with no owner', async () => {
    const f = fake(site);
    const found = await crawl(f.page, 'http://app.test', { panels: false });
    expect(f.switched).toEqual([]);
    expect(found.offered.map((o) => o.key)).toEqual(['/', '/ › dialog:S', '/a', '/b']);
  });

  it('replays a visitor’s click as a click, with an owner known', async () => {
    const f = fake(site);
    await replay(f.page, 'http://app.test', '/', {
      steps: [{ scope: 'body', nth: 0, name: 'S' }],
      seams: { owner: f.hers },
    });
    expect(await f.page.evaluate('open')).toEqual([{ role: 'dialog', name: 'S' }]);
    expect(f.switched).toEqual([]);
  });

  it('replays her click that opens something', async () => {
    const f = fake({ '/': { hers: [{ name: 'Log', opens: 'Log' }] } });
    await replay(f.page, 'http://app.test', '/', {
      steps: [
        { scope: 'body', nth: 0, name: 'owner', kind: 'switch' },
        { scope: 'body', nth: 0, name: 'Log', kind: 'owner' },
      ],
      seams: { owner: f.hers },
    });
    expect(await f.page.evaluate('open')).toEqual([{ role: 'dialog', name: 'Log' }]);
  });

  it('replays her click whose pop-up comes after the page settled', async () => {
    const f = fake({ '/': { hers: [{ name: 'Log' }] } });
    let late = false;
    const evaluate = f.page.evaluate.bind(f.page);
    f.page.evaluate = async (expr: string) => {
      if (late && expr.endsWith('!== window.__before')) return true;
      return evaluate(expr);
    };
    f.page.waitForFunction = () => Promise.resolve(void (late = true));
    const steps = [
      { scope: 'body' as const, nth: 0, name: 'owner', kind: 'switch' as const },
      { scope: 'body' as const, nth: 0, name: 'Log', kind: 'owner' as const },
    ];
    await replay(f.page, 'http://app.test', '/', { steps, seams: { owner: f.hers } });
    expect(late).toBe(true);
  });

  it('replays a switch, and says which of her clicks opened nothing', async () => {
    const f = fake(site);
    const steps = [
      { scope: 'body' as const, nth: 0, name: 'owner', kind: 'switch' as const },
      { scope: 'body' as const, nth: 1, name: 'Mine', kind: 'owner' as const },
    ];
    await expect(replay(f.page, 'http://app.test', '/', { steps, seams: { owner: f.hers } })).rejects.toThrow(
      '"Mine" opened nothing',
    );
    expect(f.switched).toEqual(['/']);
  });
});
