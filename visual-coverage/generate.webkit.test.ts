// The generator in real WebKit, against a small site. Every key gets a named shot in each theme and
// a sidecar line. A failed shot lands in `failed`, never thrown. Only keys needing saved data are
// shot with it.

import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { Server } from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { webkit } from 'playwright';
import type { Browser } from 'playwright';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { axeViolations } from '../visual-review/axe/axe-check.ts';
import { motionProblems } from '../visual-review/motion/motion-check.ts';
import { generate, keepingMotion } from './generate.ts';

const SUF = '-p-linux.png';

const runs = Boolean(process.env.CI) || existsSync(webkit.executablePath());

const SITE: Record<string, string> = {
  '/': `<a href="/about">About</a><button aria-haspopup="dialog" onclick="const d=document.createElement('div');d.setAttribute('role','dialog');d.setAttribute('aria-label','Add');d.textContent='x';document.body.append(d)">Add</button>`,
  '/about': '<p>about</p>',
};

// A name box whose list of remembered names opens only with names saved.
const NAMES: Record<string, string> = {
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

let PAGES = SITE;

describe.skipIf(!runs)('generate, in WebKit', () => {
  let server: Server;
  let browser: Browser;
  let origin = '';
  beforeAll(async () => {
    server = createServer((req, res) => {
      const body = PAGES[req.url ?? ''];
      res.writeHead(body === undefined ? 404 : 200, { 'content-type': 'text/html' }).end(body ?? 'no');
    });
    await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
    origin = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
    browser = await webkit.launch();
  });
  afterAll(async () => {
    await browser?.close();
    server?.close();
  });
  afterEach(() => {
    PAGES = SITE;
  });

  it('shoots each key in each theme, and reports the ones it could not', async () => {
    const base = mkdtempSync(path.join(tmpdir(), 'gen-'));
    mkdirSync(path.join(base, 'visual-shots/s-snapshots'), { recursive: true });
    const page = await browser.newPage();
    const themes: string[] = [];
    const events: string[] = [];
    const out = await generate(
      page,
      origin,
      {
        themes: ['dark', 'light'],
        prepare: async (_p, theme) => void (themes.push(theme), events.push(`prepare:${theme}`)),
        ready: async () => void events.push('ready'),
        shoot: async (_p, name) => {
          events.push('shoot');
          if (name.includes('about') && name.endsWith('light')) throw new Error('boom');
          writeFileSync(path.join(base, 'visual-shots/s-snapshots', `${name}${SUF}`), name);
          // Another test's picture, written meanwhile by a parallel worker.
          writeFileSync(path.join(base, 'visual-shots/s-snapshots', `other${SUF}`), 'x');
        },
      },
      3,
      SUF,
      base,
    );
    expect(out.offered.map((o) => o.key).sort()).toEqual(['/', '/ › dialog:Add', '/about']);
    expect(out.failed).toEqual({ '/about': 'boom' });
    // With no checks given, nothing is broken.
    expect(out.broken).toEqual({});
    const lines = readFileSync(path.join(base, 'visual-shots/coverage/shots-3.jsonl'), 'utf8')
      .trim()
      .split('\n')
      .map((l) => JSON.parse(l));
    expect(lines.map((l) => l.name).sort()).toEqual([
      'route-about-dark',
      'route-dialog-add-dark',
      'route-dialog-add-light',
      'route-home-dark',
      'route-home-light',
    ]);
    expect(lines.find((l) => l.name === 'route-dialog-add-dark')).toMatchObject({
      path: '/',
      open: [{ role: 'dialog', name: 'Add' }],
      generated: true,
    });
    // Each line holds its own picture, not the one another worker wrote meanwhile.
    for (const l of lines) expect(l.pngs).toEqual([path.join('visual-shots', 's-snapshots', `${l.name}${SUF}`)]);
    expect(themes).toContain('light');
    // The crawl came first, in the first theme, and the app's own ready ran in it.
    const first = events.indexOf('shoot');
    const before = events.slice(0, first);
    expect(before.filter((e) => e === 'ready').length).toBeGreaterThan(3);
    expect(before.filter((e) => e === 'prepare:dark').length).toBeGreaterThan(3);
    expect(new Set(before)).toEqual(new Set(['prepare:dark', 'ready']));
    const written = JSON.parse(readFileSync(path.join(base, 'visual-shots/coverage/offered-3.json'), 'utf8'));
    expect(written.failed).toEqual({ '/about': 'boom' });
    expect(written.project).toBe(SUF);
  });

  it('shoots every key once on the further pages an app gives, merging what each answered', async () => {
    // Each load asks, and each page is answered with its own number.
    const ask = `<script>fetch('/gql', { method: 'POST', body: JSON.stringify({ query: 'query A { a }' }) })
.then((r) => r.json()).then(() => (document.body.dataset.answered = '1'));</script>`;
    PAGES = Object.fromEntries(Object.entries(SITE).map(([url, html]) => [url, html + ask]));
    const base = mkdtempSync(path.join(tmpdir(), 'gen-'));
    mkdirSync(path.join(base, 'visual-shots/s-snapshots'), { recursive: true });
    const page = await browser.newPage();
    const used = new Set<unknown>();
    const further: unknown[] = [];
    await generate(
      page,
      origin,
      {
        themes: ['dark', 'light'],
        prepare: async (p) => {
          const own = further.indexOf(p) + 1;
          await p.route('**/gql', (r) => r.fulfill({ json: { data: { page: own } } }));
        },
        ready: async (p) => void (await p.waitForFunction('document.body.dataset.answered')),
        another: async () => {
          const more = await browser.newPage();
          further.push(more);
          return more;
        },
        shoot: async (p, name) => {
          used.add(p);
          writeFileSync(path.join(base, 'visual-shots/s-snapshots', `${name}${SUF}`), name);
        },
      },
      5,
      SUF,
      base,
    );
    expect(further.length).toBe(2);
    expect(used.size).toBe(3);
    const lines = readFileSync(path.join(base, 'visual-shots/coverage/shots-5.jsonl'), 'utf8').trim().split('\n');
    // In the shots' order, each theme's keys in turn, whichever page ended first.
    expect(lines.map((l) => JSON.parse(l).name)).toEqual([
      'route-home-dark',
      'route-dialog-add-dark',
      'route-about-dark',
      'route-home-light',
      'route-dialog-add-light',
      'route-about-light',
    ]);
    const written = JSON.parse(readFileSync(path.join(base, 'visual-shots/coverage/answers-5.json'), 'utf8'));
    expect(written.answers).toEqual([0, 1, 2].map((n) => ({ query: 'query A { a }', data: { page: n } })));
  });

  it('checks every shot, each theme or once a state, and returns what broke by shot', async () => {
    const base = mkdtempSync(path.join(tmpdir(), 'gen-'));
    mkdirSync(path.join(base, 'visual-shots/s-snapshots'), { recursive: true });
    const page = await browser.newPage();
    let theme = '';
    const ran: string[] = [];
    const out = await generate(
      page,
      origin,
      {
        themes: ['dark', 'light'],
        prepare: async (_p, t) => void (theme = t),
        ready: async () => undefined,
        shoot: async (_p, name) => writeFileSync(path.join(base, 'visual-shots/s-snapshots', `${name}${SUF}`), name),
      },
      0,
      SUF,
      base,
      [
        {
          everyTheme: true,
          find: async (p) => {
            const about = (await p.evaluate('location.pathname')) === '/about';
            ran.push(`each:${theme}`);
            return about ? `contrast in ${theme}` : '';
          },
        },
        {
          find: async (p) => {
            ran.push(`once:${theme}`);
            if ((await p.evaluate('location.pathname')) === '/about') throw new Error(`page gone${'.'.repeat(400)}`);
            return '';
          },
        },
      ],
    );
    expect(out.broken).toEqual({
      // A long error is kept to 300 characters.
      'route-about-dark': `contrast in dark\na check did not run: page gone${'.'.repeat(291)}`,
      'route-about-light': 'contrast in light',
    });
    // Three states: the first check ran in both themes, the second in the first alone.
    expect(ran.filter((r) => r === 'each:dark')).toHaveLength(3);
    expect(ran.filter((r) => r === 'each:light')).toHaveLength(3);
    expect(ran.filter((r) => r === 'once:dark')).toHaveLength(3);
    expect(ran).not.toContain('once:light');
    // A broken page is still shot, and is not an offered key the run could not shoot.
    expect(out.failed).toEqual({});
  });

  it.each(['reduce', 'no-preference'] as const)(
    'leaves the clock and motion (%s) as they were for the next shot, after the real checks',
    async (reducedMotion) => {
      const base = mkdtempSync(path.join(tmpdir(), 'gen-'));
      mkdirSync(path.join(base, 'visual-shots/s-snapshots'), { recursive: true });
      const page = await browser.newPage({ reducedMotion });
      const seen: unknown[] = [];
      await generate(
        page,
        origin,
        {
          themes: ['dark', 'light'],
          prepare: async () => undefined,
          ready: async () => undefined,
          shoot: async (p, name) => {
            seen.push(
              await p.evaluate(
                "[new Date().getFullYear() > 2000, matchMedia('(prefers-reduced-motion: reduce)').matches]",
              ),
            );
            writeFileSync(path.join(base, 'visual-shots/s-snapshots', `${name}${SUF}`), name);
          },
        },
        0,
        SUF,
        base,
        [
          { find: (p) => keepingMotion(p, async () => ((await motionProblems(p)).length ? 'moves' : '')) },
          { everyTheme: true, find: async (p) => (await axeViolations(p, { restick: true }), '') },
        ],
      );
      expect(seen).toHaveLength(6);
      for (const s of seen) expect(s).toEqual([true, reducedMotion === 'reduce']);
    },
  );

  describe('the trace of a failed screen', () => {
    /** Shoots the site in both themes, then replays what failed, with what the run said and attached. */
    const traced = async (o: {
      check?: (path: string, name: string) => string;
      strays?: (name: string, list: string[]) => void;
      limit?: number;
      hang?: boolean;
    }) => {
      const base = mkdtempSync(path.join(tmpdir(), 'gen-'));
      mkdirSync(path.join(base, 'visual-shots/s-snapshots'), { recursive: true });
      const page = await browser.newPage();
      const list: string[] = [];
      const shot: string[] = [];
      const checked: string[] = [];
      let replaying = false;
      const run = await generate(
        page,
        origin,
        {
          themes: ['dark', 'light'],
          prepare: async () => undefined,
          ready: async () => {
            if (replaying && o.hang) await new Promise(() => undefined);
          },
          strays: () => list,
          shoot: async (p, name) => {
            shot.push(name);
            writeFileSync(path.join(base, 'visual-shots/s-snapshots', `${name}${SUF}`), name);
            o.strays?.(name, list);
            await p.evaluate('1');
          },
        },
        0,
        SUF,
        base,
        [
          {
            everyTheme: true,
            find: async (p, name) => {
              checked.push(name);
              if (replaying) o.strays?.(name.replace('-replay', ''), list);
              return o.check?.((await p.evaluate('location.pathname')) as string, name) ?? '';
            },
          },
        ],
      );
      const attachments: { name: string; contentType: string; path?: string }[] = [];
      const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
      const shots = shot.length;
      replaying = true;
      await run.retrace(
        { outputPath: (...parts) => path.join(base, 'out', ...parts), attachments },
        ...(o.limit ? ([o.limit] as const) : []),
      );
      const said = log.mock.calls.flat().join('\n');
      log.mockRestore();
      await page.close();
      // A replay takes no shot, so none is written over.
      expect(shot).toHaveLength(shots);
      return { attachments, said, checked, broken: run.broken };
    };

    it('records and says nothing when nothing failed', async () => {
      const { attachments, said, checked } = await traced({});
      expect(attachments).toEqual([]);
      expect(said).toBe('');
      expect(checked).toHaveLength(6);
    });

    it('replays each failed screen with tracing on, under a name of its own', async () => {
      const { attachments, said, checked } = await traced({
        check: (at, name) => (at === '/about' ? `no name on ${name}` : ''),
      });
      expect(attachments.map((a) => [a.name, a.contentType, path.basename(a.path!)])).toEqual([
        ['trace', 'application/zip', 'trace-route-about-dark.zip'],
        ['trace', 'application/zip', 'trace-route-about-light.zip'],
      ]);
      // A zip with the replay's steps in it.
      const zip = readFileSync(attachments[0].path!);
      expect(zip.subarray(0, 2).toString()).toBe('PK');
      expect(zip.includes('trace.trace')).toBe(true);
      expect(checked.slice(6)).toEqual(['route-about-dark-replay', 'route-about-light-replay']);
      expect(said).toContain('trace 1 of 2, route-about-dark: the replay failed the same way');
    });

    it('says when a replay does not reproduce the failure', async () => {
      const { said, broken } = await traced({
        check: (at, name) => (at === '/about' && !name.endsWith('-replay') ? 'flickers' : ''),
      });
      expect(said).toContain('route-about-dark: the replay did not reproduce the failure');
      expect(Object.keys(broken)).toEqual(['route-about-dark', 'route-about-light']);
    });

    it('replays a screen the app caught straying, though no check failed it', async () => {
      const { attachments, said, broken } = await traced({
        strays: (name, list) => {
          if (name === 'route-about-dark') list.push('query Unstubbed');
        },
      });
      expect(broken).toEqual({});
      expect(attachments.map((a) => path.basename(a.path!))).toEqual(['trace-route-about-dark.zip']);
      expect(said).toContain('route-about-dark: the replay failed the same way');
    });

    it('gives up on a replay that hangs, keeps its trace, and names the screens left out', async () => {
      const { attachments, said } = await traced({
        check: (at) => (at === '/about' ? 'broken' : ''),
        hang: true,
        limit: 2000,
      });
      expect(attachments).toHaveLength(1);
      expect(said).toContain('the replay did not finish: it was still running after 2 s');
      expect(said).toContain('no trace for 1 more failed screen(s): route-about-light');
    });
  });

  it('waits for the page to be ready before it replays a click', async () => {
    // The control is disabled until the app's own ready enables it, as an app's is while it loads.
    PAGES = {
      '/': `<button id="add" disabled aria-haspopup="dialog" onclick="const d=document.createElement('div');d.setAttribute('role','dialog');d.setAttribute('aria-label','Add');d.textContent='x';document.body.append(d)">Add</button>`,
    };
    const base = mkdtempSync(path.join(tmpdir(), 'gen-'));
    mkdirSync(path.join(base, 'visual-shots/s-snapshots'), { recursive: true });
    const page = await browser.newPage();
    const out = await generate(
      page,
      origin,
      {
        themes: ['dark'],
        prepare: async () => undefined,
        ready: async (p) => void (await p.evaluate("document.getElementById('add').disabled = false")),
        shoot: async (_p, name) => writeFileSync(path.join(base, 'visual-shots/s-snapshots', `${name}${SUF}`), name),
      },
      4,
      SUF,
      base,
    );
    expect(out.offered.map((o) => o.key).sort()).toEqual(['/', '/ › dialog:Add']);
    expect(out.failed).toEqual({});
  });

  it('records the GraphQL answers the page got, once each, for the fixture check', async () => {
    PAGES = {
      '/': `<script>fetch('/gql', { method: 'POST', body: JSON.stringify({ query: 'query A { a }' }) });
fetch('/gql', { method: 'POST', body: 'not json' });
fetch('/gql', { method: 'POST', body: JSON.stringify({ other: 1 }) });
fetch('/gql', { method: 'GET' });</script>`,
    };
    const base = mkdtempSync(path.join(tmpdir(), 'gen-'));
    const page = await browser.newPage();
    await generate(
      page,
      origin,
      {
        themes: ['dark'],
        prepare: async (p) => {
          await p.route('**/gql', (r) => r.fulfill({ json: { data: { a: 1 } } }));
        },
        ready: async () => {},
        shoot: async () => {},
      },
      4,
      SUF,
      base,
    );
    const written = JSON.parse(readFileSync(path.join(base, 'visual-shots/coverage/answers-4.json'), 'utf8'));
    expect(written).toEqual({ answers: [{ query: 'query A { a }', data: { a: 1 } }] });
  });

  it('keeps a long error to 300 characters', async () => {
    const base = mkdtempSync(path.join(tmpdir(), 'gen-'));
    const page = await browser.newPage();
    const out = await generate(
      page,
      origin,
      {
        themes: ['dark'],
        prepare: async () => {},
        ready: async () => {},
        shoot: async () => {
          throw new Error('x'.repeat(400));
        },
      },
      0,
      SUF,
      base,
    );
    expect(out.failed['/']).toBe('x'.repeat(300));
  });

  it('keeps the text of a thing thrown that is not an error', async () => {
    const base = mkdtempSync(path.join(tmpdir(), 'gen-'));
    const page = await browser.newPage();
    const out = await generate(
      page,
      origin,
      {
        themes: ['dark'],
        prepare: async () => {},
        ready: async () => {},
        shoot: async () => {
          throw 'plain text';
        },
      },
      0,
      SUF,
      base,
    );
    expect(out.failed['/']).toBe('plain text');
  });

  it('shoots a key only saved data reaches with the data in, and the rest with it out', async () => {
    PAGES = NAMES;
    const base = mkdtempSync(path.join(tmpdir(), 'gen-'));
    const page = await browser.newPage();
    const seen: Record<string, { stored: unknown; list: unknown }> = {};
    const out = await generate(
      page,
      origin,
      {
        themes: ['dark'],
        saved: { 'app:names': '["Ana"]' },
        prepare: async () => {},
        ready: async () => {},
        shoot: async (p, name) => {
          seen[name] = {
            stored: await p.evaluate(() => localStorage.getItem('app:names')),
            list: await p.evaluate(() => document.getElementById('list') !== null),
          };
        },
      },
      0,
      SUF,
      base,
    );
    expect(out.offered.map((o) => [o.key, o.saved])).toEqual([
      ['/', undefined],
      ['/ › group:Recent players', true],
    ]);
    expect(seen).toEqual({
      'route-home-dark': { stored: null, list: false },
      'route-group-recent-players-dark': { stored: '["Ana"]', list: true },
    });
  });
});
