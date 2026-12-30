// The crawl in real WebKit, against a small site this test answers. A second site covers a name
// box's saved-data list. Each crawl runs once, for all the tests that read it.
//
// This repo's Check job installs WebKit (ci.yml), so it always runs there. Elsewhere it needs
// `npx playwright install --with-deps webkit`; Claude's cloud has only Chromium.

import { existsSync } from 'node:fs';
import { webkit } from 'playwright';
import type { Browser, Page } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { crawl, replay } from './crawl.ts';
import { openNow } from './triggers.ts';
import type { Crawl } from './crawl.ts';

const runs = Boolean(process.env.CI) || existsSync(webkit.executablePath());
const ORIGIN = 'http://app.test';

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

// Name boxes are comboboxes only with names saved; each list is button groups, one opening a
// dialog. One sits before a closed menu, which must not count as innermost. The other is in an open
// sheet.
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

/** A page that `pages` answers, with no server. `/file` is a download. */
async function sitePage(browser: Browser, pages: Record<string, string>): Promise<Page> {
  const page = await browser.newPage();
  await page.route('**/*', (route) => {
    const { pathname } = new URL(route.request().url());
    if (pathname === '/file')
      return route.fulfill({
        contentType: 'application/octet-stream',
        headers: { 'content-disposition': 'attachment; filename=x.bin' },
        body: 'x',
      });
    const body = pages[pathname];
    return route.fulfill({ status: body === undefined ? 404 : 200, contentType: 'text/html', body: body ?? 'no' });
  });
  return page;
}

describe.skipIf(!runs)('crawl, in WebKit', () => {
  let browser: Browser;
  let alone: Crawl;
  let together: Crawl;
  let loads = 0;
  let deleted: string | undefined;
  beforeAll(async () => {
    browser = await webkit.launch();
    const [one, ...three] = await Promise.all([0, 1, 2, 3].map(() => sitePage(browser, SITE)));
    [alone, together] = await Promise.all([
      crawl(one, ORIGIN, { prepare: () => Promise.resolve(void (loads += 1)) }),
      crawl(three[0], ORIGIN, { more: three.slice(1) }),
    ]);
    deleted = await one.evaluate(() => document.body.dataset.deleted);
  }, 120_000);
  afterAll(async () => {
    await browser?.close();
  });

  it('finds the same, in the same order, on three pages as on one', () => {
    expect(together).toEqual(alone);
  });

  it('finds the routes, the dialog, the menu inside it, and skips what is destructive', () => {
    expect(alone.offered.map((o) => o.key).sort()).toEqual(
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
    expect(alone.skipped.toSorted()).toEqual([
      '/: "Blocked" (could not be clicked)',
      '/: "Delete all" (a destructive name)',
      '/file: a download',
    ]);
    const menu = alone.offered.find((o) => o.key.endsWith('menu:More options'))!;
    expect(menu.steps.map((s) => s.name)).toEqual(['Add', 'More']);
    expect(menu.path).toBe('/');
    expect(deleted).toBeUndefined();
  });

  it('calls prepare before every load', () => {
    expect(loads).toBeGreaterThan(5);
  });
});

describe.skipIf(!runs)('crawl, in WebKit, with saved data', () => {
  let browser: Browser;
  let saved: Crawl;
  let first: Crawl;
  beforeAll(async () => {
    browser = await webkit.launch();
    const [one, two] = await Promise.all([0, 1].map(() => sitePage(browser, NAMES)));
    [saved, first] = await Promise.all([crawl(one, ORIGIN, { saved: { 'app:names': '["Ana"]' } }), crawl(two, ORIGIN)]);
  }, 120_000);
  afterAll(async () => {
    await browser?.close();
  });

  it('finds each box’s list and what opens inside it only with the data, marked saved', () => {
    expect(saved.offered.map((o) => [o.key, o.saved])).toEqual([
      ['/', undefined],
      ['/ › group:Recent players', true],
      ['/ › group:Recent players › dialog:Ana', true],
      ['/ › group:Partners', true],
      ['/ › group:Partners › dialog:Bo', true],
    ]);
  });

  it('finds no list on a first visit', () => {
    expect(first.offered.map((o) => o.key)).toEqual(['/']);
  });
});

// A "+1" for folded keywords can show on one load and not on a later one.
const SHIFTED = `<button aria-haspopup="dialog" onclick="open1('Helper')">Helper</button>
<button aria-haspopup="dialog" onclick="open1('Ask')">Ask</button>
<script>
function open1(name) {
  const d = document.createElement('div');
  d.setAttribute('role', 'dialog');
  d.setAttribute('aria-label', name);
  d.textContent = 'x';
  document.body.append(d);
}
</script>`;

describe.skipIf(!runs)('replay, in WebKit', () => {
  let browser: Browser;
  let page: Page;
  beforeAll(async () => {
    browser = await webkit.launch();
    page = await sitePage(browser, { '/': SHIFTED });
    // A browser's first load takes longer than the replay.
    await page.goto(ORIGIN);
  }, 60_000);
  afterAll(async () => {
    await browser?.close();
  });

  it('clicks the control of the recorded name when one before it has gone', async () => {
    // Recorded on a load with one more control before it, so it was second.
    await replay(page, ORIGIN, '/', { steps: [{ scope: 'body', nth: 1, name: 'Helper' }], seams: {} });
    expect(await openNow(page)).toEqual([{ role: 'dialog', name: 'Helper' }]);
  });
});
