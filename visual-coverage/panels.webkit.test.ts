// Pass 4 in real WebKit (ci#362), against a small site: panel, tabs, a tab-only page, and flows on
// three games. The same pages hold the negatives.

import { existsSync } from 'node:fs';
import { createServer } from 'node:http';
import type { Server } from 'node:http';
import { webkit } from 'playwright';
import type { Browser } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { crawl, replay } from './crawl.ts';
import type { Crawl } from './crawl.ts';

const runs = Boolean(process.env.CI) || existsSync(webkit.executablePath());

const HOME = `<a href="/score/a">A</a><a href="/score/b">B</a><a href="/score/c">C</a>
<section aria-label="Always here">static</section>
<div role="group" aria-label="Sort"><button aria-pressed="true">New</button><button aria-pressed="false">Old</button></div>
<button id="helper" aria-expanded="false">Helper</button>
<button onclick="document.body.dataset.deleted='yes'">Delete everything</button>
<div id="slot"></div>
<script>
const slot = document.getElementById('slot');
document.getElementById('helper').onclick = (e) => {
  e.target.setAttribute('aria-expanded', 'true');
  slot.innerHTML = '<section aria-label="Helper"><div role="group" aria-label="Helper tabs">' +
    '<button aria-pressed="true">Setup</button><button aria-pressed="false">Rules</button><button aria-pressed="false">End</button></div>' +
    '<div id="body">setup</div></section>';
  const tabs = [...slot.querySelectorAll('[aria-pressed]')];
  for (const t of tabs) t.onclick = () => {
    for (const o of tabs) o.setAttribute('aria-pressed', String(o === t));
    document.getElementById('body').innerHTML = t.textContent === 'Rules' ? '<a href="/extra">Extra</a>' : t.textContent;
  };
};
</script>`;

const GAME = `<h1>Game</h1><div id="stage"><button id="start">Start</button><button>Delete round</button><button id="idle">Next</button></div>
<script>
document.getElementById('start').onclick = () => {
  document.getElementById('stage').innerHTML = '<h1>Playing</h1><input type="number" aria-label="Eggs"><button id="go" disabled>See results</button>';
  document.querySelector('input').oninput = (e) => { document.getElementById('go').disabled = e.target.value === ''; };
  document.getElementById('go').onclick = () => {
    document.getElementById('stage').innerHTML = '<h1>Results</h1>';
  };
};
</script>`;

const SITE: Record<string, string> = {
  '/': HOME,
  '/score/a': GAME,
  '/score/b': GAME,
  '/score/c': GAME,
  '/extra': '<p>extra</p>',
};

describe.skipIf(!runs)('crawl pass 4, in WebKit', () => {
  let server: Server;
  let browser: Browser;
  let origin = '';
  /** one crawl of the site, which the tests read */
  let found: Crawl;
  let deleted: unknown;
  beforeAll(async () => {
    server = createServer((req, res) => {
      const body = SITE[req.url ?? ''];
      res.writeHead(body === undefined ? 404 : 200, { 'content-type': 'text/html' }).end(body ?? 'no');
    });
    await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
    origin = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
    browser = await webkit.launch();
    const page = await browser.newPage();
    found = await crawl(page, origin);
    deleted = await page.evaluate(() => document.body.dataset.deleted);
    await page.close();
  });
  afterAll(async () => {
    await browser?.close();
    server?.close();
  });

  it('finds the panel, each tab, the flow on every game, and a page linked from inside a tab', () => {
    expect(found.offered.map((o) => o.key).sort()).toEqual(
      [
        '/',
        '/ › region:Helper',
        '/ › region:Helper › tab:Rules',
        '/ › region:Helper › tab:End',
        '/extra',
        '/score/:param',
        '/score/:param › step:Start',
        '/score/:param › step:Start › step:See results',
        '/score/:param › page:b › step:Start',
        '/score/:param › page:b › step:Start › step:See results',
        '/score/:param › page:c › step:Start',
        '/score/:param › page:c › step:Start › step:See results',
      ].sort(),
    );
    expect(deleted).toBeUndefined();
  });

  it('keys a game’s page by what fills the route’s parameter, in its shot’s own open list', () => {
    const b = found.offered.find((o) => o.key === '/score/:param › page:b › step:Start')!;
    expect(b.open).toEqual([
      { role: 'page', name: 'b' },
      { role: 'step', name: 'Start' },
    ]);
    expect(b.path).toBe('/score/b');
  });

  /** the state a key was found in, replayed on a fresh page */
  const replayed = async (key: string) => {
    const page = await browser.newPage();
    const { path, steps } = found.offered.find((o) => o.key === key)!;
    await replay(page, origin, path, steps, {});
    return page;
  };

  it('replays a tab to the state it was found in', async () => {
    const page = await replayed('/ › region:Helper › tab:End');
    expect(await page.locator('#body').textContent()).toBe('End');
    await page.close();
  });

  it('replays a flow to the state it was found in', async () => {
    const page = await replayed('/score/:param › step:Start › step:See results');
    expect(await page.locator('#stage h1').textContent()).toBe('Results');
    await page.close();
  });

  it('takes no region that was there before the click, and no toggle group outside a panel', () => {
    const keys = found.offered.map((o) => o.key).join('\n');
    expect(keys).not.toContain('Always here');
    expect(keys).not.toContain('Old');
  });
});

// A page's own view switch, a group of filter chips, and a menu with no role.
const SWITCHES = `<div role="group" aria-label="View"><button aria-pressed="true">List</button><button aria-pressed="false">Grid</button></div>
<div role="radiogroup" aria-label="Shelf"><button role="radio" aria-checked="true">Owned</button><button role="radio" aria-checked="false">Wanted</button></div>
<div role="group" aria-label="Filters"><button aria-pressed="false">Short</button><button aria-pressed="false">Long</button></div>
<button aria-expanded="false" aria-controls="sorts">Sort by</button>
<ul id="sorts" style="position:absolute" hidden><li><button aria-haspopup="dialog" onclick="document.body.insertAdjacentHTML('beforeend','<div role=dialog aria-label=Inside>x</div>')">More</button></li></ul>
<script>
for (const group of document.querySelectorAll('[role=group], [role=radiogroup]')) {
  const attr = group.getAttribute('role') === 'radiogroup' ? 'aria-checked' : 'aria-pressed';
  const all = [...group.querySelectorAll('button')];
  for (const b of all) b.onclick = () => all.forEach((o) => o.setAttribute(attr, String(o === b)));
}
const sort = document.querySelector('[aria-controls=sorts]');
sort.onclick = () => { sort.setAttribute('aria-expanded', 'true'); document.getElementById('sorts').hidden = false; };
</script>`;

describe.skipIf(!runs)('view switches and roleless menus, in WebKit', () => {
  let server: Server;
  let browser: Browser;
  let origin: string;
  let found: Crawl;
  beforeAll(async () => {
    server = createServer((_req, res) => {
      res.writeHead(200, { 'content-type': 'text/html' }).end(SWITCHES);
    });
    await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
    origin = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
    browser = await webkit.launch();
    const page = await browser.newPage();
    found = await crawl(page, origin);
    await page.close();
  });
  afterAll(async () => {
    await browser?.close();
    server?.close();
  });

  it('offers each view and each pair of them once, the menu but nothing inside it, and no filter chip', () => {
    expect(found.offered.map((o) => o.key).sort()).toEqual(
      ['/', '/ › dropdown:Sort by', '/ › view:Grid', '/ › view:Grid › view:Wanted', '/ › view:Wanted'].sort(),
    );
  });

  it('replays two switches to the state they were found in', async () => {
    const { path, steps } = found.offered.find((o) => o.key === '/ › view:Grid › view:Wanted')!;
    const page = await browser.newPage();
    await replay(page, origin, path, steps, {});
    await expect(page.locator('[aria-pressed=true], [aria-checked=true]').allTextContents()).resolves.toEqual([
      'Grid',
      'Wanted',
    ]);
    await page.close();
  });
});
