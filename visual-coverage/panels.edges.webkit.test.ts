// Pass 4's edges in real WebKit (ci#362): what it must not click, what it puts back, panel-linked pages
// and limits. Small sites keep crawls quick. `/__hit/<id>` tallies clicks, compared with a
// `panels: false` crawl.

import { existsSync } from 'node:fs';
import { createServer } from 'node:http';
import type { Server } from 'node:http';
import { webkit } from 'playwright';
import type { Browser } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { crawl } from './crawl.ts';

const runs = Boolean(process.env.CI) || existsSync(webkit.executablePath());

/** A page's script that tallies a click on `id`. */
const hit = (id: string) => `fetch('/__hit/${id}')`;

const links = (...paths: string[]) => paths.map((p) => `<a href="${p}">${p}</a>`).join('');

/** A page with a button that opens one named panel, as the pages of a game do. */
const withPanel = (
  name: string,
  inner = 'text',
) => `<button id="o" aria-expanded="false">Open</button><div id="slot"></div>
<script>document.getElementById('o').onclick = () => {
  document.getElementById('slot').innerHTML = ${JSON.stringify(`<section aria-label="${name}">${inner}</section>`)};
};</script>`;

const GROUP = `<div role="group" aria-label="Modes">
<button aria-pressed="true">One</button>
<button aria-pressed="false">Two</button>
<button aria-pressed="false" id="same">Same</button>
<button aria-pressed="false" id="hide">Hide</button>
<button aria-pressed="false" id="blocked" style="pointer-events:none">Blocked</button>
<button aria-pressed="false" id="del">Delete</button>
</div>`;
const GROUP_SCRIPT = `<script>
const slot = document.getElementById('slot');
const watch = () => {
  const group = slot.querySelector('[role=group]');
  if (!group) return;
  for (const b of group.querySelectorAll('button')) b.onclick = () => {
    if (b.id === 'del') ${hit('delete')};
    if (b.id === 'hide') slot.innerHTML = '';
    if (b.id === 'one' || b.id === 'same' || b.id === 'del') return;
    for (const o of group.querySelectorAll('button')) o.setAttribute('aria-pressed', String(o === b));
  };
};
document.getElementById('o').addEventListener('click', () => setTimeout(watch, 0));
</script>`;

/** Three games of a route. The first and third open a panel with tabs and links; the second has no control. */
const GAME_PAGES: Record<string, string> = {
  '/h/1': `${withPanel('Panel', GROUP + links('/item/9'))}${GROUP_SCRIPT}`,
  '/h/2': '<p>nothing to open</p>',
  '/h/3': withPanel('Panel'),
  '/item/9': '<p>nine</p>',
};

const FLOWS: Record<string, string> = {
  // Start, Begin, Finish, See results: four deep, and the pass stops at three.
  '/flow/chain': `<div id="s"></div><script>
const names = ['Start', 'Begin', 'Finish', 'See results'];
let i = 0;
const show = () => {
  const stage = document.getElementById('s');
  stage.innerHTML = '<h1>Stage ' + i + '</h1>' + (names[i] ? '<button>' + names[i] + '</button>' : '');
  const b = stage.querySelector('button');
  if (b) b.onclick = () => { i += 1; show(); };
};
show();
</script>`,
  // The first Start is disabled; the second is the one that works.
  '/flow/twin': `<h1>Twin</h1><div id="s"><button disabled>Start</button><button id="b">Start</button></div>
<script>document.getElementById('b').onclick = () => { document.getElementById('s').innerHTML = '<h1>Started</h1>'; };</script>`,
  // A Start that cannot be clicked, and a Finish that changes nothing.
  '/flow/dead': `<h1>Dead</h1><button style="pointer-events:none">Start</button><button>Finish</button>`,
};

const noop = (id: string, label: string) =>
  `<button aria-expanded="false" id="${id}">${label}</button><script>document.getElementById('${id}').onclick = () => ${hit(id)};</script>`;

/** A tab whose click is tallied, for a page looked at more than once to show. */
const CHAIN_TAB = `<div role="group" aria-label="Views"><button aria-pressed="true">Now</button><button aria-pressed="false" onclick="this.setAttribute('aria-pressed','true');${hit('chain')}">Later</button></div>`;

const CLICKS: Record<string, string> = {
  '/': links('/noop', '/popup', '/shift', '/item/1'),
  '/noop': noop('noop', 'Noop'),
  // A control that opens a pop-up with an inert control in it: neither is pass 4's to click.
  '/popup': `<button aria-haspopup="dialog" id="p">Popup</button><div id="d"></div>
<script>document.getElementById('p').onclick = () => {
  ${hit('popup')};
  document.getElementById('d').innerHTML = '<div role="dialog" aria-label="Pop"><button aria-expanded="false" id="inner">Inner</button></div>';
  document.getElementById('inner').onclick = () => ${hit('inner')};
};</script>`,
  // Clicking A puts a new button before B: B is where it was only on a page put back.
  '/shift': `<button aria-expanded="false" id="a">A</button><button aria-expanded="false" id="b">B</button>
<script>
document.getElementById('a').onclick = () => {
  ${hit('a')};
  const c = document.createElement('button');
  c.setAttribute('aria-expanded', 'false');
  c.textContent = 'C';
  c.onclick = () => ${hit('c')};
  document.getElementById('b').before(c);
};
document.getElementById('b').onclick = () => ${hit('b')};
</script>`,
  // A route whose other pages are found only inside its panel and its tab.
  '/item/1': `${withPanel('Item', links('/item/2') + '<div role="group" aria-label="Views"><button aria-pressed="true">Now</button><button aria-pressed="false" id="more">More</button></div>')}
${noop('itemnoop', 'Idle')}
<script>
document.getElementById('o').addEventListener('click', () => setTimeout(() => {
  const more = document.getElementById('more');
  more.onclick = () => { more.parentElement.insertAdjacentHTML('afterend', ${JSON.stringify(links('/item/3'))}); more.setAttribute('aria-pressed', 'true'); };
}, 0));
</script>`,
  '/item/2': withPanel('Item'),
  '/item/3': withPanel('Item'),
};

describe.skipIf(!runs)('crawl pass 4 edges, in WebKit', () => {
  let server: Server;
  let browser: Browser;
  let origin = '';
  let site: Record<string, string> = {};
  let hits: Record<string, number> = {};
  beforeAll(async () => {
    server = createServer((req, res) => {
      const url = req.url ?? '';
      if (url.startsWith('/__hit/')) {
        const id = url.slice('/__hit/'.length);
        hits[id] = (hits[id] ?? 0) + 1;
        res.writeHead(204).end();
        return;
      }
      if (url === '/download') {
        hits.download = (hits.download ?? 0) + 1;
        res
          .writeHead(200, { 'content-type': 'text/plain', 'content-disposition': 'attachment; filename=a.txt' })
          .end('a');
        return;
      }
      const body = site[url];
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

  /** Crawls the site once, with pass 4 or without, and returns the keys, the notes and what was clicked. */
  const run = async (pages: Record<string, string>, panels = true, everyPage?: boolean) => {
    site = pages;
    hits = {};
    const page = await browser.newPage();
    const found = await crawl(page, origin, { panels, everyPage });
    await page.close();
    const saved = found.offered.filter((o) => o.saved).map((o) => o.key);
    const steps = new Map(found.offered.map((o) => [o.key, o.steps]));
    return { keys: found.offered.map((o) => o.key).sort(), capped: found.capped, hits: { ...hits }, saved, steps };
  };

  it('counts a tab only when it flips; one that does not, hides the panel, cannot be clicked or is a delete is not', async () => {
    const found = await run({ '/': links('/h/1', '/h/2', '/h/3'), ...GAME_PAGES });
    expect(found.keys.filter((k) => k.includes('tab:'))).toEqual(['/h/:id › region:Panel › tab:Two']);
    expect(found.hits.delete).toBeUndefined();
  });

  it('visits a route’s other pages with the first page’s openers, whichever page lacks a control', async () => {
    const found = await run({ '/': links('/h/1', '/h/2', '/h/3'), ...GAME_PAGES });
    expect(found.keys.filter((k) => k.startsWith('/h/:id'))).toEqual([
      '/h/:id',
      '/h/:id › page:3 › region:Panel',
      '/h/:id › region:Panel',
      '/h/:id › region:Panel › tab:Two',
    ]);
  });

  it('takes the pages linked inside a panel, and leaves out a link that is a download', async () => {
    const found = await run({
      '/': links('/h/1', '/h/2', '/h/3'),
      ...GAME_PAGES,
      '/h/1': withPanel('Panel', links('/item/9', '/download')),
    });
    expect(found.keys).toContain('/item/:id');
    expect(found.keys.join('\n')).not.toContain('download');
  });

  it('follows a flow three steps and no further, picks the working one of two buttons, and skips a dead one', async () => {
    const found = await run({ '/': links('/flow/chain', '/flow/twin', '/flow/dead'), ...FLOWS });
    expect(found.keys.filter((k) => k.startsWith('/flow'))).toEqual([
      '/flow/:param',
      '/flow/:param › page:twin › step:Start',
      '/flow/:param › step:Start',
      '/flow/:param › step:Start › step:Begin',
      '/flow/:param › step:Start › step:Begin › step:Finish',
    ]);
  });

  it('clicks only what the pop-up pass saw open nothing, once a page, and puts the page back after each', async () => {
    const on = await run(CLICKS);
    const off = await run(CLICKS, false);
    const extra = Object.fromEntries(
      Object.keys({ ...on.hits, ...off.hits }).map((id) => [id, (on.hits[id] ?? 0) - (off.hits[id] ?? 0)]),
    );
    expect(extra).toEqual({ noop: 1, popup: 0, inner: 0, a: 1, b: 1, itemnoop: 1 });
    expect(on.keys.filter((k) => k.startsWith('/item'))).toEqual([
      '/item/:id',
      '/item/:id › page:2 › region:Item',
      '/item/:id › page:3 › region:Item',
      '/item/:id › region:Item',
      '/item/:id › region:Item › tab:More',
    ]);
  }, 90_000);

  it('names a route by its pattern when its pages are found in different rounds', async () => {
    const pages: Record<string, string> = {
      '/': links('/g/1', '/g/2', '/g/3'),
      // The first game's calculator is found in round one, others' in round two. So the route is named
      // per page at first (a pattern needs three). Every key ends up with the pattern's name.
      '/g/1': withPanel('Game', links('/calc/alpha')),
      '/g/2': withPanel('Game', links('/calc/beta')),
      '/g/3': withPanel('Game', links('/calc/gamma')),
      '/calc/alpha': FLOWS['/flow/twin'],
      '/calc/beta': FLOWS['/flow/twin'],
      '/calc/gamma': FLOWS['/flow/twin'],
    };
    const found = await run(pages);
    expect(found.keys.filter((k) => k.startsWith('/calc'))).toEqual([
      '/calc/:param',
      '/calc/:param › page:beta › step:Start',
      '/calc/:param › page:gamma › step:Start',
      '/calc/:param › step:Start',
    ]);
  }, 120_000);

  it('visits twelve pages of a route with a panel and says so, and says nothing of a route with none', async () => {
    const ids = Array.from({ length: 13 }, (_, i) => i + 1);
    const pages: Record<string, string> = {
      '/': links(
        ...ids.map((n) => `/g/${n}`),
        ...ids.map((n) => `/plain/${n}`),
        ...ids.slice(0, 12).map((n) => `/full/${n}`),
        '/few/1',
      ),
    };
    // Exactly twelve pages are all visited, and so are fewer: neither is capped.
    for (const n of ids.slice(0, 12)) pages[`/full/${n}`] = withPanel('Full');
    pages['/few/1'] = withPanel('Few');
    for (const n of ids) {
      pages[`/g/${n}`] = withPanel('Game');
      pages[`/plain/${n}`] = '<p>plain</p>';
    }
    const found = await run(pages);
    expect(found.capped).toEqual(['/g/:id: only 12 of 13 pages visited']);
    expect(found.keys.filter((k) => k.startsWith('/g/')).length).toBe(1 + 1 + 11);
    expect(found.keys).toContain('/g/:id › page:12 › region:Game');
    expect(found.keys).not.toContain('/g/:id › page:13 › region:Game');
  }, 180_000);

  it('takes the pages linked from a route’s other pages too, and follows them three rounds deep', async () => {
    const pages: Record<string, string> = {
      '/': links('/g/1', '/g/2', '/g/3', '/a/1'),
      // Only the second and third games link to a calculator, so the first page cannot have found them.
      '/g/1': withPanel('Game'),
      '/g/2': withPanel('Game', links('/calc/2')),
      '/g/3': withPanel('Game', links('/calc/3')),
      '/calc/2': FLOWS['/flow/twin'],
      '/calc/3': FLOWS['/flow/twin'],
    };
    // A chain: page 5 is found only on page 4's turn, one round too late. Each panel's tab counts clicks, so a
    // twice-visited page shows. The first links a download, tried once, not every round.
    for (let n = 1; n <= 5; n++)
      pages[`/a/${n}`] = withPanel('Next', links(`/a/${n + 1}`, ...(n === 1 ? ['/download'] : [])) + CHAIN_TAB);
    const found = await run(pages);
    expect(found.keys.filter((k) => k.startsWith('/calc'))).toEqual([
      '/calc/:id',
      '/calc/:id › page:3 › step:Start',
      '/calc/:id › step:Start',
    ]);
    expect(found.keys.filter((k) => k.startsWith('/a/'))).toEqual([
      '/a/:id',
      '/a/:id › page:2 › region:Next',
      '/a/:id › page:2 › region:Next › tab:Later',
      '/a/:id › page:3 › region:Next',
      '/a/:id › page:3 › region:Next › tab:Later',
      '/a/:id › page:4 › region:Next',
      '/a/:id › page:4 › region:Next › tab:Later',
      '/a/:id › region:Next',
      '/a/:id › region:Next › tab:Later',
    ]);
    const quiet = await run(pages, false);
    expect(found.hits.chain - (quiet.hits.chain ?? 0)).toBe(4);
    expect(found.hits.download).toBe(1);
  }, 120_000);

  it('finds the first page’s control again by name on a page that puts another before it, and clicks the new one', async () => {
    const tool = (name: string, id: string) =>
      `<button aria-expanded="false" id="${id}">${name}</button><div id="${id}s"></div>
<script>document.getElementById('${id}').onclick = () => {
  document.getElementById('${id}s').innerHTML = '<section aria-label="${name}">text</section>';
};</script>`;
    const found = await run({
      '/': links('/g/1', '/g/2'),
      '/g/1': tool('Rules', 'r'),
      '/g/2': tool('Checker', 'c') + tool('Rules', 'r'),
    });
    expect(found.keys.filter((k) => k.startsWith('/g/:id'))).toEqual([
      '/g/:id',
      '/g/:id › page:2 › region:Checker',
      '/g/:id › page:2 › region:Rules',
      '/g/:id › region:Rules',
    ]);
  });

  it('with everyPage, looks at every page: past twelve, on a route whose first page has nothing, pop-ups too', async () => {
    const ids = Array.from({ length: 14 }, (_, i) => i + 1);
    const pages: Record<string, string> = {
      '/': links(...ids.map((i) => `/g/${i}`), '/q/1', '/q/2', '/q/3'),
      // A route whose first page opens nothing: only everyPage looks at its other pages.
      '/q/1': '<p>quiet</p>',
      '/q/2': `<button aria-haspopup="dialog" id="p">Help</button><div id="d"></div>
<script>document.getElementById('p').onclick = () => {
  document.getElementById('d').innerHTML = '<div role="dialog" aria-label="Help">help</div>';
};</script>`,
      '/q/3': '<p>quiet</p>',
    };
    for (const i of ids) pages[`/g/${i}`] = withPanel('Panel');
    const some = await run(pages);
    expect(some.keys.filter((k) => k.startsWith('/g/:id › page:'))).toHaveLength(11);
    expect(some.capped).toEqual(['/g/:id: only 12 of 14 pages visited']);
    expect(some.keys.filter((k) => k.startsWith('/q/'))).toEqual(['/q/:id']);
    const every = await run(pages, true, true);
    // Each of the thirteen other pages itself, and its panel.
    expect(every.keys.filter((k) => /^\/g\/:id › page:\d+$/.test(k))).toHaveLength(13);
    expect(some.keys.filter((k) => /^\/g\/:id › page:\d+$/.test(k))).toEqual([]);
    expect(every.keys.filter((k) => /^\/g\/:id › page:\d+ › region:Panel$/.test(k))).toHaveLength(13);
    expect(every.capped).toEqual([]);
    expect(every.keys.filter((k) => k.startsWith('/q/'))).toEqual([
      '/q/:id',
      '/q/:id › page:2',
      '/q/:id › page:2 › dialog:Help',
      // A later page that opens nothing is still shot.
      '/q/:id › page:3',
    ]);
    // A page is shot as it loads, with nothing clicked.
    expect(every.steps.get('/q/:id › page:2')).toEqual([]);
  }, 120_000);

  it('compares every other page with the first, and clicks a new pop-up control once, offering it only with everyPage', async () => {
    const pages = {
      '/': links('/m/1', '/m/2', '/m/3'),
      '/m/1': withPanel('Rules'),
      // A control of the same name that opens nothing, and a pop-up the first page has no control for.
      '/m/2': `<button aria-expanded="false">Open</button><button aria-haspopup="dialog" id="h">Help</button><div id="d"></div>
<script>document.getElementById('h').onclick = () => {
  ${hit('help')};
  document.getElementById('d').innerHTML = '<div role="dialog" aria-label="Help">help</div>';
};</script>`,
      '/m/3': withPanel('Rules'),
    };
    const some = await run(pages);
    expect(some.keys.filter((k) => k.startsWith('/m/'))).toEqual([
      '/m/:id',
      '/m/:id › page:3 › region:Rules',
      '/m/:id › region:Rules',
    ]);
    expect(some.hits.help).toBe(1);
    const every = await run(pages, true, true);
    expect(every.keys).toContain('/m/:id › page:2 › dialog:Help');
    // Once to see what it opens, and once again to look inside the pop-up.
    expect(every.hits.help).toBe(2);
    expect(every.saved).toEqual([]);
  });
});
