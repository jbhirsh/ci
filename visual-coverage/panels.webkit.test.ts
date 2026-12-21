// Pass 4 in real WebKit (ci#362), against a small site: a button that opens a
// named section (a panel), its tabs, a page reached only from inside a tab,
// and a game page with a Start then See results flow on three games. The
// negatives are on the same pages: a section that was there before the click,
// a toggle group on the body, a destructive button and a Start that changes
// nothing.

import { existsSync } from 'node:fs';
import { createServer } from 'node:http';
import type { Server } from 'node:http';
import { webkit } from 'playwright';
import type { Browser } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { crawl } from './crawl.ts';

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
  beforeAll(async () => {
    server = createServer((req, res) => {
      const body = SITE[req.url ?? ''];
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

  it('finds the panel, each tab, the flow on every game, and a page linked from inside a tab', async () => {
    const page = await browser.newPage();
    const found = await crawl(page, origin);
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
    expect(await page.evaluate(() => document.body.dataset.deleted)).toBeUndefined();
  });

  it('keys a game’s page by what fills the route’s parameter, in its shot’s own open list', async () => {
    const page = await browser.newPage();
    const found = await crawl(page, origin);
    const b = found.offered.find((o) => o.key === '/score/:param › page:b › step:Start')!;
    expect(b.open).toEqual([
      { role: 'page', name: 'b' },
      { role: 'step', name: 'Start' },
    ]);
    expect(b.path).toBe('/score/b');
  });

  it('replays a tab and a flow to the state it was found in', async () => {
    const page = await browser.newPage();
    const found = await crawl(page, origin);
    const { replay } = await import('./crawl.ts');
    const tab = found.offered.find((o) => o.key === '/ › region:Helper › tab:End')!;
    await replay(page, origin, tab.path, tab.steps, {});
    expect(await page.locator('#body').textContent()).toBe('End');
    const results = found.offered.find((o) => o.key === '/score/:param › step:Start › step:See results')!;
    await replay(page, origin, results.path, results.steps, {});
    expect(await page.locator('#stage h1').textContent()).toBe('Results');
  });

  it('takes no region that was there before the click, and no toggle group outside a panel', async () => {
    const page = await browser.newPage();
    const found = await crawl(page, origin);
    const keys = found.offered.map((o) => o.key).join('\n');
    expect(keys).not.toContain('Always here');
    expect(keys).not.toContain('Old');
  });
});
