// What the crawl does when a click or a load fails: a hang fails it, anything else is noted.

import { describe, expect, it } from 'vitest';
import { crawl } from './crawl.ts';
import type { Seams } from './crawl.ts';
import type { Page } from './keys.ts';
import { Unsettled } from './settle.ts';

interface Fails {
  /** the paths whose load throws */
  load?: Record<string, Error>;
  /** the controls, by name, whose click throws */
  click?: Record<string, Error>;
}
interface Site {
  [path: string]: {
    links?: string[];
    /** controls with `aria-haspopup`: they open no pop-up here */
    triggers?: string[];
    /** clicking this trigger shows the panel `P`, which links to `inPanel` */
    opensPanel?: string;
    inPanel?: string[];
    /** a flow's buttons */
    flow?: string[];
  };
}

/** A page of an invented site, with a panel and a flow. */
function fake(site: Site, fails: Fails = {}) {
  let path = '/';
  let panel = false;
  const clicks: string[] = [];
  const here = () => site[path] ?? {};
  const click = (name: string) => (o: { trial?: boolean }) => {
    if (o.trial) return Promise.resolve();
    clicks.push(`${path} ${name}`);
    if (fails.click?.[name]) return Promise.reject(fails.click[name]);
    if (name === here().opensPanel) panel = true;

    return Promise.resolve();
  };
  const chain = (names: () => string[]) => {
    const locator = { locator: () => locator, nth: (n: number) => ({ click: click(names()[n]) }) };
    return locator;
  };
  const page = {
    goto: (url: string) => {
      path = new URL(url).pathname;
      panel = false;
      if (fails.load?.[path]) return Promise.reject(fails.load[path]);
      return Promise.resolve({ headers: () => ({ 'content-type': 'text/html' }) });
    },
    evaluate: (expr: string) => {
      // The owner's look at the screen, which lists links too.
      if (expr.includes('data-crawl')) return Promise.resolve({ open: [], controls: [], headings: [], shape: '' });
      if (expr.includes('inAlert'))
        return Promise.resolve((here().triggers ?? []).map((name) => ({ name, sig: name })));
      if (expr.includes('a[href]')) {
        const links = [...(here().links ?? []), ...(panel ? (here().inPanel ?? []) : [])];
        return Promise.resolve(links.map((link) => new URL(link, 'http://app.test').href));
      }
      if (expr.includes(".map((el) => el.getAttribute('aria-label')")) return Promise.resolve(panel ? ['P'] : []);
      if (expr.includes('const flow = new RegExp'))
        return Promise.resolve((here().flow ?? []).map((name, nth) => ({ name, nth })));
      return Promise.resolve([]);
    },
    locator: (sel: string) => (sel === 'button' ? chain(() => here().flow ?? []) : chain(() => here().triggers ?? [])),
    waitForFunction: () => Promise.resolve(true),
  } as unknown as Page;
  return { page, clicks };
}

const run = (site: Site, fails?: Fails, seams?: Seams) => crawl(fake(site, fails).page, 'http://app.test', seams);
const hung = () => new Unsettled('hung');

describe('crawl, a hang', () => {
  const panelled: Site = { '/': { triggers: ['Show'], opensPanel: 'Show', inPanel: ['/x'] }, '/x': {} };

  it('fails on a page that never settles as it loads', async () => {
    await expect(run({ '/': {} }, { load: { '/': hung() } })).rejects.toThrow('hung');
  });

  it('fails on a page linked from a panel that never settles', async () => {
    await expect(run(panelled, { load: { '/x': hung() } })).rejects.toThrow('hung');
  });

  it('fails on a control that never settles', async () => {
    await expect(run({ '/': { triggers: ['Go'] } }, { click: { Go: hung() } })).rejects.toThrow('hung');
  });

  it('fails on an owner’s switch that never settles', async () => {
    const owner = { switch: async () => Promise.reject(hung()), settled: () => Promise.resolve(undefined) };
    await expect(run({ '/': {} }, {}, { owner })).rejects.toThrow('hung');
  });
});

describe('crawl, what fails', () => {
  it('leaves out a panel’s link that is no page', async () => {
    const site: Site = { '/': { triggers: ['Show'], opensPanel: 'Show', inPanel: ['/file'] } };
    const found = await run(site, { load: { '/file': new Error('not a page') } });
    expect(found.offered.map((o) => o.key)).toEqual(['/', '/ › region:P']);
  });

  it('notes a flow’s button it cannot click, by route', async () => {
    const found = await run({ '/': { flow: ['Start'] } }, { click: { Start: new Error('covered') } });
    expect(found.skipped).toEqual(['/: "Start" (could not be clicked)']);
  });
});

describe('crawl, a route’s other pages', () => {
  it('probes there only the controls the first page lacks', async () => {
    const f = fake({
      '/': { links: ['/g/a', '/g/b', '/g/c'] },
      '/g/a': { triggers: ['Old'] },
      '/g/b': { triggers: ['Old', 'New'] },
      '/g/c': { triggers: ['Old'] },
    });
    await crawl(f.page, 'http://app.test', { everyPage: true });
    // Its new control: probed, then clicked for a panel. The known one, inert on the first page, neither.
    expect(f.clicks.filter((c) => c.startsWith('/g/b'))).toEqual(['/g/b New', '/g/b New']);
  });
});
