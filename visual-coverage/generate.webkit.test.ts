// The generator in real WebKit, against a small site: every key gets a shot
// named for it, in each theme, with its line in the sidecar; a shot that
// cannot be taken is reported in `failed`, never thrown.

import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { Server } from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { webkit } from 'playwright';
import type { Browser } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { generate } from './generate.ts';

const SUF = '-p-linux.png';

const runs = Boolean(process.env.CI) || existsSync(webkit.executablePath());

const PAGES: Record<string, string> = {
  '/': `<a href="/about">About</a><button aria-haspopup="dialog" onclick="const d=document.createElement('div');d.setAttribute('role','dialog');d.setAttribute('aria-label','Add');d.textContent='x';document.body.append(d)">Add</button>`,
  '/about': '<p>about</p>',
};

describe.skipIf(!runs)('generate, in WebKit', () => {
  let server: Server;
  let browser: Browser;
  let origin = '';
  beforeAll(async () => {
    server = createServer((req, res) => {
      const body = PAGES[req.url ?? ''];
      res
        .writeHead(body === undefined ? 404 : 200, { 'content-type': 'text/html' })
        .end(body ?? 'no');
    });
    await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
    origin = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
    browser = await webkit.launch();
  });
  afterAll(async () => {
    await browser?.close();
    server?.close();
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
    for (const l of lines)
      expect(l.pngs).toEqual([path.join('visual-shots', 's-snapshots', `${l.name}${SUF}`)]);
    expect(themes).toContain('light');
    // The crawl came first, in the first theme, and the app's own ready ran in it.
    const first = events.indexOf('shoot');
    const before = events.slice(0, first);
    expect(before.filter((e) => e === 'ready').length).toBeGreaterThan(3);
    expect(before.filter((e) => e === 'prepare:dark').length).toBeGreaterThan(3);
    expect(new Set(before)).toEqual(new Set(['prepare:dark', 'ready']));
    const written = JSON.parse(
      readFileSync(path.join(base, 'visual-shots/coverage/offered-3.json'), 'utf8'),
    );
    expect(written.failed).toEqual({ '/about': 'boom' });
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
});
