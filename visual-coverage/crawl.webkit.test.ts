// The crawl in real WebKit, against a small site served from this test:
// paths folded to patterns, a dialog and a menu inside it found by role and
// name, a destructive control and one that cannot be clicked skipped, a download
// left out, a control that opens nothing ignored; and, on a second site, a
// name box whose list of remembered names (a group, not a listbox) opens only
// with saved data, found with the data and named as the box's own list.
//
// This repo's Check job installs WebKit (ci.yml), so the test always runs
// there. Elsewhere it runs when WebKit is installed (`npx playwright
// install --with-deps webkit`; a Claude cloud session has only Chromium).

import { existsSync } from 'node:fs';
import { createServer } from 'node:http';
import type { Server } from 'node:http';
import { webkit } from 'playwright';
import type { Browser } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { crawl } from './crawl.ts';

const runs = Boolean(process.env.CI) || existsSync(webkit.executablePath());

const HOME = `<a href="/g/a">A</a><a href="/g/b">B</a><a href="/g/c">C</a><a href="/about">About</a><a href="/hid">Hid</a><a href="https://elsewhere.test/x">out</a><a href="/rules/book.pdf">pdf</a><a href="/file">file</a>
<button aria-haspopup="dialog" onclick="openAdd()">Add</button>
<button aria-haspopup="dialog" onclick="document.body.dataset.deleted='yes'">Delete all</button>
<button aria-expanded="false" aria-controls="none">Nothing</button>
<button aria-haspopup="dialog" style="pointer-events:none">Blocked</button>
<script>
function openAdd(){
  const d=document.createElement('div');d.setAttribute('role','dialog');d.setAttribute('aria-label','Add game');
  d.innerHTML='<h2>Add game</h2><button aria-haspopup="menu" id="more">More</button>';
  document.body.append(d);
  d.querySelector('#more').onclick=()=>{const m=document.createElement('div');m.setAttribute('role','menu');m.setAttribute('aria-label','More options');m.textContent='x';d.append(m);};
}
</script>`;
const SITE: Record<string, string> = {
  '/': HOME,
  '/about': '<p>about</p>',
  // A closed dialog kept in the page (hidden) must not stand for the one the button opens.
  '/hid': `<div role="dialog" aria-label="Kept closed" style="display:none">x</div>
<button aria-haspopup="dialog" onclick="setTimeout(() => { const d=document.createElement('div');d.setAttribute('role','dialog');d.setAttribute('aria-label','Real one');d.textContent='x';document.body.append(d); }, 100)">Open</button>`,
  '/g/a': '<p>a</p>',
  '/g/b': '<p>b</p>',
  '/g/c': '<p>c</p>',
};

// Name boxes: comboboxes only with names saved, each list a group of buttons, one opening a
// dialog. One box is on the page and puts its list before a closed menu kept in the page, which
// must not stand for the innermost pop-up; the other is in a sheet open from the start, with its
// list inside the sheet.
const NAMES: Record<string, string> = {
  '/': `<input id="box" aria-label="Player name">
<div role="dialog" aria-label="Welcome"><input id="box2" aria-label="Partner name"></div>
<div role="menu" aria-label="Closed" id="closed" style="display:none">x</div>
<script>
function wire(box, id, label, who, place) {
  if (!localStorage.getItem('app:names')) return;
  box.setAttribute('role', 'combobox');
  box.setAttribute('aria-expanded', 'false');
  box.onclick = () => {
    if (document.getElementById(id)) return;
    const g = document.createElement('div');
    g.id = id;
    g.setAttribute('role', 'group');
    g.setAttribute('aria-label', label);
    g.innerHTML = '<button>' + who + '</button><button aria-haspopup="dialog">About ' + who + '</button>';
    place(g);
    g.lastChild.onclick = () => {
      const d = document.createElement('div');
      d.setAttribute('role', 'dialog');
      d.setAttribute('aria-label', who);
      d.textContent = 'x';
      document.body.append(d);
    };
    box.setAttribute('aria-expanded', 'true');
    box.setAttribute('aria-controls', id);
  };
}
const closed = document.getElementById('closed');
wire(document.getElementById('box'), 'list', 'Recent players', 'Ana', (g) => document.body.insertBefore(g, closed));
wire(document.getElementById('box2'), 'list2', 'Partners', 'Bo', (g) => document.querySelector('[role=dialog]').append(g));
</script>`,
};

/** Serves `pages` on a port of its own. */
async function serve(pages: Record<string, string>): Promise<{ server: Server; origin: string }> {
  const server = createServer((req, res) => {
    const body = pages[req.url ?? ''];
    res
      .writeHead(body === undefined ? 404 : 200, { 'content-type': 'text/html' })
      .end(body ?? 'no');
  });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  return { server, origin: `http://127.0.0.1:${(server.address() as { port: number }).port}` };
}

describe.skipIf(!runs)('crawl, in WebKit', () => {
  let server: Server;
  let browser: Browser;
  let origin = '';
  beforeAll(async () => {
    server = createServer((req, res) => {
      if (req.url === '/file') {
        res
          .writeHead(200, {
            'content-type': 'application/octet-stream',
            'content-disposition': 'attachment; filename=x.bin',
          })
          .end('x');
        return;
      }
      const body = SITE[req.url ?? ''];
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

  it('finds the routes, the dialog, the menu inside it, and skips what is destructive', async () => {
    const page = await browser.newPage();
    const found = await crawl(page, origin);
    expect(found.offered.map((o) => o.key).sort()).toEqual(
      [
        '/',
        '/about',
        '/hid',
        '/hid › dialog:Real one',
        '/g/:param',
        '/ › dialog:Add game',
        '/ › dialog:Add game › menu:More options',
      ].sort(),
    );
    expect(found.skipped.sort()).toEqual([
      '/: "Blocked" (could not be clicked)',
      '/: "Delete all" (a destructive name)',
      '/file: a download',
    ]);
    const menu = found.offered.find((o) => o.key.endsWith('menu:More options'))!;
    expect(menu.steps.map((s) => s.name)).toEqual(['Add', 'More']);
    expect(menu.path).toBe('/');
    expect(await page.evaluate(() => document.body.dataset.deleted)).toBeUndefined();
  });

  it('calls prepare before every load', async () => {
    const page = await browser.newPage();
    let calls = 0;
    await crawl(page, origin, { prepare: async () => void (calls += 1) });
    expect(calls).toBeGreaterThan(5);
  });
});

describe.skipIf(!runs)('crawl, in WebKit, with saved data', () => {
  let server: Server;
  let browser: Browser;
  let origin = '';
  beforeAll(async () => {
    ({ server, origin } = await serve(NAMES));
    browser = await webkit.launch();
  });
  afterAll(async () => {
    await browser?.close();
    server?.close();
  });

  it('finds each box’s list and what opens inside it only with the data, marked saved', async () => {
    const page = await browser.newPage();
    const found = await crawl(page, origin, { saved: { 'app:names': '["Ana"]' } });
    expect(found.offered.map((o) => [o.key, o.saved])).toEqual([
      ['/', undefined],
      ['/ › group:Recent players', true],
      ['/ › group:Recent players › dialog:Ana', true],
      ['/ › group:Partners', true],
      ['/ › group:Partners › dialog:Bo', true],
    ]);
  });

  it('finds no list on a first visit', async () => {
    const page = await browser.newPage();
    const found = await crawl(page, origin);
    expect(found.offered.map((o) => o.key)).toEqual(['/']);
  });
});
