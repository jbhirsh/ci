// The generator in real WebKit: what only a browser can show. Each site is as small as what it
// tests, and tests of one run share it. generate.test.ts and generate.seams.test.ts cover the rest
// with no browser.

import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { webkit } from 'playwright';
import type { Browser, Page } from 'playwright';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { axeViolations } from '../visual-review/axe/axe-check.ts';
import { motionProblems } from '../visual-review/motion/motion-check.ts';
import { footKeys, generate, keepingMotion } from './generate.ts';
import type { Adapter, Check, Shared } from './generate.ts';
import type { Offered, Step } from './keys.ts';

const SUF = '-p-linux.png';
const ORIGIN = 'http://app.test';

const runs = Boolean(process.env.CI) || existsSync(webkit.executablePath());

const add = `const d=document.createElement('div');d.setAttribute('role','dialog');d.setAttribute('aria-label','Add');d.textContent='x';document.body.append(d)`;
const ONE = { '/': '<p>one</p>' };

// A name box whose list of remembered names opens only with names saved.
const NAMES = {
  '/': `<input id="box" aria-label="Player name">
<script>
const box = document.getElementById('box');
if (localStorage.getItem('app:names')) {
  box.setAttribute('role', 'combobox');
  box.setAttribute('aria-expanded', 'false');
  box.onclick = () => {
    const g = document.createElement('div');
    g.id = 'list';
    g.setAttribute('role', 'group');
    g.setAttribute('aria-label', 'Recent players');
    g.textContent = 'Ana';
    document.body.append(g);
    box.setAttribute('aria-expanded', 'true');
    box.setAttribute('aria-controls', 'list');
  };
}
</script>`,
};

describe.skipIf(!runs)('generate, in WebKit', () => {
  let browser: Browser;
  beforeAll(async () => {
    browser = await webkit.launch();
  });
  afterAll(async () => {
    await browser?.close();
  });

  /** A page that `pages` answers, with no server. */
  async function sitePage(
    pages: Record<string, string>,
    reducedMotion?: 'reduce' | 'no-preference',
    page?: Page,
  ): Promise<Page> {
    page ??= await browser.newPage({ reducedMotion });
    await page.route('**/*', (route) => {
      const body = pages[new URL(route.request().url()).pathname];
      return route.fulfill({ status: body === undefined ? 404 : 200, contentType: 'text/html', body: body ?? 'no' });
    });
    return page;
  }

  /** Runs `generate` over `pages`. Each shot is written where the generator looks for pictures. */
  async function run(
    pages: Record<string, string>,
    adapter: Partial<Adapter<Page>> = {},
    o: {
      worker?: number;
      checks?: Check<Page>[];
      reducedMotion?: 'reduce' | 'no-preference';
      /** write another test's picture at each shot, as a parallel worker would */
      stray?: boolean;
      /** write or read one crawl shared by two runs */
      shared?: Shared;
      /** the page to use, in place of a new one */
      page?: Page;
    } = {},
  ) {
    const base = mkdtempSync(path.join(tmpdir(), 'gen-'));
    mkdirSync(path.join(base, 'visual-shots/s-snapshots'), { recursive: true });
    const page = await sitePage(pages, o.reducedMotion, o.page);
    const out = await generate(
      page,
      ORIGIN,
      {
        themes: ['dark'],
        prepare: async () => undefined,
        ready: async () => undefined,
        ...adapter,
        shoot: async (p, name) => {
          writeFileSync(path.join(base, 'visual-shots/s-snapshots', `${name}${SUF}`), name);
          if (o.stray) writeFileSync(path.join(base, 'visual-shots/s-snapshots', `other${SUF}`), name);
          await adapter.shoot?.(p, name);
        },
      },
      o.worker ?? 0,
      SUF,
      base,
      o.checks,
      undefined,
      o.shared,
    );
    const side = (file: string) => readFileSync(path.join(base, 'visual-shots/coverage', file), 'utf8');
    const lines = () =>
      side(`shots-${o.worker ?? 0}.jsonl`)
        .trim()
        .split('\n')
        .map((l) => JSON.parse(l));
    return { ...out, base, page, side, lines };
  }

  describe('the bottom of a screen', () => {
    const page = (body: string) => ({ '/': `<body style="margin:0">${body}` });
    const atEnd: Check<Page> = {
      atEnd: true,
      find: async (p, name) =>
        (await p.evaluate(`${JSON.stringify(name)}.includes('at-foot') && scrollY === 0`)) as string,
    };

    it('is shot, and checked scrolled there, when content is hidden past it', async () => {
      const out = await run(page('<div style="height:2000px">tall</div>'), {}, { checks: [atEnd] });
      expect(out.lines().map((l) => l.name)).toEqual(['route-home-dark', 'route-at-foot-dark']);
      expect(out.broken).toEqual({});
    });

    it('is not shot when the screen shows it all', async () => {
      const out = await run(page('<div style="height:100px">short</div>'));
      expect(out.lines().map((l) => l.name)).toEqual(['route-home-dark']);
    });

    it('is the dialog’s own end, where a dialog scrolls', async () => {
      const sheet = `<div role="dialog" aria-label="Sheet" style="position:fixed;inset:0;overflow:auto"><div style="height:2000px">rows</div></div>`;
      const seen: unknown[] = [];
      await run(page(sheet), {
        shoot: async (p) => void seen.push(await p.evaluate("document.querySelector('[role=dialog]').scrollTop > 0")),
      });
      expect(seen).toEqual([false, true]);
    });

    it('is picked once for each kind of page and of pop-up', () => {
      const of = (key: string, ...open: [string, string][]) =>
        ({ key, route: '/', path: '/', steps: [], open: open.map(([role, name]) => ({ role, name })) }) as Offered;
      const all = [
        of('home'),
        of('owner', ['as', 'owner']),
        of('tab', ['tab', 'Setup']),
        of('grid', ['view', 'Grid']),
        of('edit', ['dialog', 'About'], ['dialog', 'Edit']),
        of('edit-again', ['dialog', 'Edit'], ['as', 'owner']),
        of('about', ['dialog', 'About']),
      ];
      expect([...footKeys(all)]).toEqual(['home', 'grid', 'edit', 'about']);
    });

    it('is picked from games’ pop-ups once, at the one that hides the most', () => {
      const of = (name: string, hidden?: number) =>
        ({ key: name, route: '/', path: '/', steps: [], open: [{ role: 'dialog', name }], hidden }) as Offered;
      const all = [
        of('About Azul'),
        of('About Chess', 40),
        of('About Go Fish', 90),
        of('Edit Azul'),
        of('Edit Chess'),
        of('Edit Go Fish'),
        of('Rate Azul'),
        of('Rate Chess'),
        of('Rate Go Fish'),
        of('Start a poll'),
      ];
      expect([...footKeys(all)]).toEqual(['About Go Fish', 'Edit Azul', 'Rate Azul', 'Start a poll']);
    });
  });

  // generate.seams.test.ts holds a run from a search to what a run alone shoots. Here a real page
  // replays a search's keys, so no crawl runs: each file is as a search writes it.
  describe('a screen from a shared search', () => {
    const at = { route: '/', path: '/' };
    let page: Page;
    beforeAll(async () => {
      page = await browser.newPage();
    });

    /** Shoots `offered` from a search file, and returns what `look` reads on each shot's page. */
    async function fromSearch(offered: Offered[], adapter: Partial<Adapter<Page>>, look: string) {
      const file = path.join(mkdtempSync(path.join(tmpdir(), 'search-')), 'found.json');
      writeFileSync(file, JSON.stringify({ project: SUF, offered, skipped: [], capped: [], answers: [] }));
      const seen: unknown[] = [];
      const done = await run(
        { '/': NAMES['/'] },
        { ...adapter, shoot: async (p) => void seen.push(await p.evaluate(look)) },
        { shared: { found: file }, page },
      );
      expect(done.failed).toEqual({});
      // the next test is a first visit too
      await page.evaluate('localStorage.clear()');
      return seen;
    }

    it('of saved data is shot with the data in', async () => {
      const list: Offered = {
        ...at,
        key: '/ › group:Recent players',
        open: [{ role: 'group', name: 'Recent players' }],
        steps: [{ scope: 'body', nth: 0, name: 'Player name' }],
        saved: true,
      };
      const seen = await fromSearch(
        [list],
        { saved: { 'app:names': '["Ana"]' } },
        "document.getElementById('list') !== null",
      );
      // The list opens only with the data in.
      expect(seen).toEqual([true]);
    });

    it('of the owner’s is shot on her page', async () => {
      const hers = `const b=document.createElement('button');b.textContent='Edit names';b.setAttribute('aria-haspopup','dialog');b.onclick=()=>{const d=document.createElement('div');d.setAttribute('role','dialog');d.setAttribute('aria-label','Hers');d.textContent='y';document.body.append(d)};document.body.append(b)`;
      const as = { role: 'as', name: 'owner' };
      const asHer: Step = { scope: 'body', nth: 0, name: 'owner', kind: 'switch' };
      const seen = await fromSearch(
        [
          {
            ...at,
            key: '/ › dialog:Hers › as:owner',
            open: [{ role: 'dialog', name: 'Hers' }, as],
            steps: [asHer, { scope: 'body', nth: 1, name: 'Edit names', kind: 'owner' }],
          },
        ],
        { owner: { switch: async (p) => void (await p.evaluate(hers)), settled: async () => undefined } },
        "[document.body.innerText.includes('Edit names'), document.querySelector('[role=dialog]') !== null]",
      );
      // Her button, and the dialog only it opens: the replay switched to her, then clicked it.
      expect(seen).toEqual([[true, true]]);
    });
  });

  describe('a run of a site with a page and a dialog, in both themes', () => {
    const themes: string[] = [];
    const events: string[] = [];
    let done: Awaited<ReturnType<typeof run>>;
    beforeAll(async () => {
      done = await run(
        {
          '/': `<a href="/about">About</a><button aria-haspopup="dialog" onclick="${add}">Add</button>`,
          '/about': '<p>about</p>',
        },
        {
          themes: ['dark', 'light'],
          prepare: async (_p, theme) => void (themes.push(theme), events.push(`prepare:${theme}`)),
          ready: async () => void events.push('ready'),
          shoot: async () => void events.push('shoot'),
        },
        { worker: 3, stray: true },
      );
    });

    it('lists every key, and writes a line for each shot', () => {
      expect(done.offered.map((o) => o.key).sort()).toEqual(['/', '/ › dialog:Add', '/about']);
      expect([done.failed, done.broken]).toEqual([{}, {}]);
      expect(
        done
          .lines()
          .map((l) => l.name)
          .sort(),
      ).toEqual([
        'route-about-dark',
        'route-about-light',
        'route-dialog-add-dark',
        'route-dialog-add-light',
        'route-home-dark',
        'route-home-light',
      ]);
      expect(done.lines().find((l) => l.name === 'route-dialog-add-dark')).toMatchObject({
        path: '/',
        open: [{ role: 'dialog', name: 'Add' }],
        generated: true,
      });
      expect(JSON.parse(done.side('offered-3.json'))).toMatchObject({ failed: {}, project: SUF });
    });

    it('keeps on each line that shot’s own picture', () => {
      for (const l of done.lines())
        expect(l.pngs).toEqual([path.join('visual-shots', 's-snapshots', `${l.name}${SUF}`)]);
    });

    it('crawls first, in the first theme, with the app’s own ready', () => {
      expect(themes).toContain('light');
      const before = events.slice(0, events.indexOf('shoot'));
      expect(before.filter((e) => e === 'ready').length).toBeGreaterThan(3);
      expect(before.filter((e) => e === 'prepare:dark').length).toBeGreaterThan(3);
      expect(new Set(before)).toEqual(new Set(['prepare:dark', 'ready']));
    });
  });

  describe('a run over the further pages an app gives', () => {
    // Each load asks, and each page is answered with its own number.
    const ask = `<script>fetch('/gql', { method: 'POST', body: JSON.stringify({ query: 'query A { a }' }) })
.then((r) => r.json()).then(() => (document.body.dataset.answered = '1'));</script>`;
    const used = new Set<unknown>();
    const further: Page[] = [];
    let done: Awaited<ReturnType<typeof run>>;
    beforeAll(async () => {
      const pages = {
        '/': `<a href="/about">About</a><button aria-haspopup="dialog" onclick="${add}">Add</button>${ask}`,
        '/about': `<p>about</p>${ask}`,
      };
      done = await run(
        pages,
        {
          themes: ['dark', 'light'],
          prepare: async (p) => {
            const own = further.indexOf(p) + 1;
            await p.route('**/gql', (r) => r.fulfill({ json: { data: { page: own } } }));
          },
          ready: async (p) => void (await p.waitForFunction('document.body.dataset.answered')),
          another: async () => {
            const more = await sitePage(pages);
            further.push(more);
            return more;
          },
          shoot: async (p) => void used.add(p),
        },
        { worker: 5 },
      );
    });

    it('shoots every key once across them, written in the shots’ order', () => {
      expect(further.length).toBe(2);
      expect(used.size).toBe(3);
      // Each theme's keys in turn, whichever page ended first.
      expect(done.lines().map((l) => l.name)).toEqual([
        'route-home-dark',
        'route-dialog-add-dark',
        'route-about-dark',
        'route-home-light',
        'route-dialog-add-light',
        'route-about-light',
      ]);
    });

    it('merges what each page was answered', () => {
      expect(JSON.parse(done.side('answers-5.json')).answers).toEqual(
        [0, 1, 2].map((n) => ({ query: 'query A { a }', data: { page: n } })),
      );
    });
  });

  describe.each(['reduce', 'no-preference'] as const)(
    'a run with motion %s, after the real checks',
    (reducedMotion) => {
      const seen: unknown[] = [];
      beforeAll(async () => {
        await run(
          ONE,
          {
            themes: ['dark', 'light'],
            shoot: async (p) => {
              seen.push(
                await p.evaluate(
                  "[new Date().getFullYear() > 2000, matchMedia('(prefers-reduced-motion: reduce)').matches]",
                ),
              );
            },
          },
          {
            reducedMotion,
            checks: [
              { find: (p) => keepingMotion(p, async () => ((await motionProblems(p)).length ? 'moves' : '')) },
              { everyTheme: true, find: async (p) => (await axeViolations(p, { restick: true }), '') },
            ],
          },
        );
      });

      it('leaves the clock and motion as they were for the next shot', () => {
        expect(seen).toEqual([0, 1].map(() => [true, reducedMotion === 'reduce']));
      });
    },
  );

  describe('the trace of a failed screen', () => {
    let done: Awaited<ReturnType<typeof run>>;
    const attachments: { name: string; contentType: string; path?: string }[] = [];
    const checked: string[] = [];
    let said = '';
    let shots = 0;
    beforeAll(async () => {
      done = await run(
        ONE,
        { shoot: async (p) => void (shots++, await p.evaluate('1')) },
        { checks: [{ find: async (_p, name) => (checked.push(name), `no name on ${name.replace('-replay', '')}`) }] },
      );
      const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
      await done.retrace({ outputPath: (...parts) => path.join(done.base, 'out', ...parts), attachments });
      said = log.mock.calls.flat().join('\n');
      log.mockRestore();
    });

    it('replays it with tracing on, under a name of its own, and takes no shot', () => {
      expect(attachments.map((a) => [a.name, a.contentType, path.basename(a.path!)])).toEqual([
        ['trace', 'application/zip', 'trace-route-home-dark.zip'],
      ]);
      expect(checked).toEqual(['route-home-dark', 'route-home-dark-replay']);
      expect(said).toContain('trace 1 of 1, route-home-dark: the replay failed the same way');
      expect(shots).toBe(1);
    });

    it('writes a zip with the replay’s steps in it', () => {
      const zip = readFileSync(attachments[0].path!);
      expect(zip.subarray(0, 2).toString()).toBe('PK');
      expect(zip.includes('trace.trace')).toBe(true);
    });
  });

  describe('a control the app enables only once it is ready', () => {
    let done: Awaited<ReturnType<typeof run>>;
    beforeAll(async () => {
      done = await run(
        { '/': `<button id="add" disabled aria-haspopup="dialog" onclick="${add}">Add</button>` },
        { ready: async (p) => void (await p.evaluate("document.getElementById('add').disabled = false")) },
      );
    });

    it('is clicked in a replay only after ready', () => {
      expect(done.offered.map((o) => o.key).sort()).toEqual(['/', '/ › dialog:Add']);
      expect(done.failed).toEqual({});
    });
  });

  describe('a page asking GraphQL', () => {
    let done: Awaited<ReturnType<typeof run>>;
    beforeAll(async () => {
      done = await run(
        {
          '/': `<script>fetch('/gql', { method: 'POST', body: JSON.stringify({ query: 'query A { a }' }) });
fetch('/gql', { method: 'POST', body: 'not json' });
fetch('/gql', { method: 'POST', body: JSON.stringify({ other: 1 }) });
fetch('/gql', { method: 'GET' });</script>`,
        },
        { prepare: async (p) => void (await p.route('**/gql', (r) => r.fulfill({ json: { data: { a: 1 } } }))) },
        { worker: 4 },
      );
    });

    it('has its answers recorded once each, for the fixture check', () => {
      expect(JSON.parse(done.side('answers-4.json'))).toEqual({
        answers: [{ query: 'query A { a }', data: { a: 1 } }],
      });
    });
  });

  describe('a key only saved data reaches', () => {
    const seen: Record<string, { stored: unknown; list: unknown }> = {};
    let done: Awaited<ReturnType<typeof run>>;
    beforeAll(async () => {
      done = await run(NAMES, {
        saved: { 'app:names': '["Ana"]' },
        shoot: async (p, name) => {
          seen[name] = {
            stored: await p.evaluate(() => localStorage.getItem('app:names')),
            list: await p.evaluate(() => document.getElementById('list') !== null),
          };
        },
      });
    });

    it('is shot with the data in, and the rest with it out', () => {
      expect(done.offered.map((o) => [o.key, o.saved])).toEqual([
        ['/', undefined],
        ['/ › group:Recent players', true],
      ]);
      expect(seen).toEqual({
        'route-home-dark': { stored: null, list: false },
        'route-group-recent-players-dark': { stored: '["Ana"]', list: true },
      });
    });
  });
});
