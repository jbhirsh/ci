// When a click is done (settle.ts), in real WebKit. The server holds a slow answer until the page has
// drawn FRAMES frames. Only a wait for the request finds what it opens. Nothing here sleeps.

import { existsSync } from 'node:fs';
import { createServer } from 'node:http';
import type { Server, ServerResponse } from 'node:http';
import { webkit } from 'playwright';
import type { Browser } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { crawl } from './crawl.ts';
import { beforeClick, settle, Unsettled, watch } from './settle.ts';

const runs = Boolean(process.env.CI) || existsSync(webkit.executablePath());

/** Drawn between asking for something slow and its answer. */
const FRAMES = 30;

const DIALOG = `(name) => {
  const d = document.createElement('div');
  d.setAttribute('role', 'dialog');
  d.setAttribute('aria-label', name);
  d.textContent = name;
  document.body.append(d);
}`;

// `held(ask)` starts a request the server holds, and lets it go FRAMES frames later.
const HELD = `(ask) => {
  const answer = ask();
  let left = ${FRAMES};
  const draw = () => (--left ? requestAnimationFrame(draw) : fetch('/release'));
  requestAnimationFrame(draw);
  return answer;
}`;

const page = (body: string, script: string): string =>
  `<!doctype html><body>${body}<script>const dialog = ${DIALOG};\nconst held = ${HELD};\n${script}</script></body>`;

const LATE = `held(() => fetch('/late'))`;

const button = (id: string) => `<button id="${id}" aria-haspopup="dialog">${id}</button>`;

const PAGES: Record<string, string> = {
  '/chunk': page(button('lazy'), `lazy.onclick = async () => (await held(() => import('/late.js'))).default(dialog);`),
  '/fetch': page(button('asks'), `asks.onclick = async () => dialog(await (await ${LATE}).text());`),
  // The app keeps its own setTimeout, as React does.
  '/timer': page(
    button('soon'),
    `const later = window.setTimeout; soon.onclick = () => later(() => dialog('Soon'), 400);`,
  ),
  '/waterfall': page(
    button('falls'),
    `falls.onclick = async () => { await fetch('/now'); await ${LATE}; dialog('Fallen'); };`,
  ),
  '/then': page(
    button('then'),
    `document.getElementById('then').onclick = () => setTimeout(async () => { await ${LATE}; dialog('Then'); }, 300);`,
  ),
  '/finish': page(
    button('moves'),
    `moves.onclick = () => { moves.animate([{ opacity: 0 }, { opacity: 1 }], 200).onfinish = async () => { await ${LATE}; dialog('Finished'); }; };`,
  ),
  '/fade': page(
    `<style>#d { visibility: hidden; transition: visibility 0s 400ms; } #d.on { visibility: visible; }</style>
    ${button('fade')}<div id="d" role="dialog" aria-label="Faded">text</div>`,
    `fade.onclick = () => d.classList.add('on');`,
  ),
  '/tab': page(
    `<button id="shows" aria-expanded="false">Open</button><div id="slot"></div>`,
    `shows.onclick = () => {
      slot.innerHTML = '<section aria-label="Panel"><div role="tablist"><button role="tab" aria-selected="false">Slow</button></div></section>';
      const tab = slot.querySelector('[role=tab]');
      tab.onclick = async () => { await ${LATE}; tab.setAttribute('aria-selected', 'true'); };
    };`,
  ),
  '/flow': page(
    `<h1>Ready</h1><button id="start">Start</button>`,
    `start.onclick = async () => { await ${LATE}; document.querySelector('h1').textContent = 'Going'; };`,
  ),
  // Controls that open nothing, beside work that is not the click's: a poll and an unending stream.
  '/inert': page(
    Array.from({ length: 20 }, (_, i) => `<button class="b${i}" aria-expanded="false">quiet ${i}</button>`).join(''),
    `const poll = () => setTimeout(poll, 50); poll();
     new EventSource('/stream');
     for (const b of document.querySelectorAll('button')) b.onclick = () => setTimeout(() => {}, 60000);`,
  ),
  // Polls begun at load: a chain of timers, and ones set after an \`await\`, which no chain can tell.
  '/polls': page(
    button('beside'),
    `const chain = () => setTimeout(chain, 1000); chain();
     const slow = async () => { await fetch('/now'); setTimeout(slow, 1000); }; slow();
     const quick = async () => { await fetch('/now'); setTimeout(quick, 100); }; quick();
     beside.onclick = () => dialog('Beside');`,
  ),
  '/hang': page(button('stuck'), `stuck.onclick = () => fetch('/never');`),
};

describe.skipIf(!runs)('a click is read once the page is done, in WebKit', () => {
  let server: Server;
  let browser: Browser;
  let origin = '';
  const open: ServerResponse[] = [];
  /** the slow answers held back, and the releases that came before theirs */
  const late: (() => void)[] = [];
  let early = 0;
  const release = () => {
    const answer = late.shift();
    if (answer) answer();
    else early += 1;
  };
  const hold = (type: string, res: ServerResponse) => {
    const body = type === 'text/plain' ? 'Late' : `export default (dialog) => dialog('Chunk');`;
    late.push(() => res.writeHead(200, { 'content-type': type, 'cache-control': 'no-store' }).end(body));
    if (early > 0) {
      early -= 1;
      release();
    }
  };
  beforeAll(async () => {
    server = createServer((req, res) => {
      const url = req.url ?? '/';
      const send = (type: string, text: string) => res.writeHead(200, { 'content-type': type }).end(text);
      if (url === '/')
        send(
          'text/html',
          Object.keys(PAGES)
            .filter((p) => p !== '/hang')
            .map((p) => `<a href="${p}">${p}</a>`)
            .join(''),
        );
      else if (url === '/stream') {
        res.writeHead(200, { 'content-type': 'text/event-stream' }).write(': open\n\n');
        open.push(res);
      } else if (url === '/never') open.push(res);
      else if (url === '/now') send('text/plain', 'Now');
      else if (url === '/late' || url === '/late.js') hold(url === '/late' ? 'text/plain' : 'text/javascript', res);
      else if (url === '/release') {
        release();
        send('text/plain', 'ok');
      } else send('text/html', PAGES[url] ?? 'none');
    });
    await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
    origin = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
    browser = await webkit.launch();
  });
  afterAll(async () => {
    await browser?.close();
    for (const res of open) res.destroy();
    server?.closeAllConnections();
    server?.close();
  });

  it('finds what opens late, however it was put off', { timeout: 120_000 }, async () => {
    const at = await browser.newPage();
    const found = await crawl(at, origin);
    const opened = found.offered.map((o) => o.key).filter((k) => k.includes('›'));
    expect(opened.toSorted()).toEqual([
      '/chunk › dialog:Chunk',
      '/fade › dialog:Faded',
      '/fetch › dialog:Late',
      '/finish › dialog:Finished',
      '/flow › step:Start',
      '/polls › dialog:Beside',
      '/tab › region:Panel',
      '/tab › region:Panel › tab:Slow',
      '/then › dialog:Then',
      '/timer › dialog:Soon',
      '/waterfall › dialog:Fallen',
    ]);
    await at.close();
  });

  it('fails a page that never finishes, naming what it waited for', async () => {
    const at = await browser.newPage();
    await watch(at);
    await at.goto(`${origin}/hang`);
    await beforeClick(at);
    await at.locator('#stuck').click();
    const done = settle(at, 1000);
    await expect(done).rejects.toThrow(Unsettled);
    await expect(done).rejects.toThrow('/never');
    await at.close();
  });
});
