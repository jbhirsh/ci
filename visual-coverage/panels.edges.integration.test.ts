// What pass 4 clicks and counts, in real WebKit (ci#362): one page in each test, and no server. What it
// does across a site's pages is in crawl.test.ts, and a click that fails in panels.test.ts.

import { existsSync } from 'node:fs';
import { webkit } from 'playwright';
import type { Browser, Page } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { tap } from '../lib/test-page.ts';
import type { Step } from './keys.ts';
import { idsOf, panelPass } from './panels.ts';

const runs = Boolean(process.env.CI) || existsSync(webkit.executablePath());

// Each script is in a block, as `setContent` keeps the names of the last page's.

/** A button that shows one panel of `tabs`, the first selected. Each tab does something else. */
const panelOf = (tabs: string[]) => `<button id="o">Open</button><div id="slot"></div>
<script>{
const slot = document.getElementById('slot');
document.getElementById('o').onclick = () => {
  slot.innerHTML = '<section aria-label="Panel"><div role="group" aria-label="Modes">' +
    ${JSON.stringify(tabs)}.map((n) => '<button aria-pressed="' + (n === 'One') + '">' + n + '</button>').join('') +
    '</div></section>';
  const all = [...slot.querySelectorAll('button')];
  for (const b of all) b.onclick = () => {
    if (b.textContent === 'Delete') window.deleted = true;
    else if (b.textContent === 'Hide') slot.innerHTML = '';
    else if (b.textContent === 'Two') for (const o of all) o.setAttribute('aria-pressed', String(o === b));
  };
};
}</script>`;

// Start, Begin, Finish, See results: four deep, and the pass stops at three.
const CHAIN = `<div id="s"></div><script>{
const names = ['Start', 'Begin', 'Finish', 'See results'];
let i = 0;
const show = () => {
  const stage = document.getElementById('s');
  stage.innerHTML = '<h1>Stage ' + i + '</h1>' + (names[i] ? '<button>' + names[i] + '</button>' : '');
  const b = stage.querySelector('button');
  if (b) b.onclick = () => { i += 1; show(); };
};
show();
}</script>`;

// The first Start is disabled; the second is the one that works. Finish changes nothing.
const TWIN = `<h1>Twin</h1><div id="s"><button disabled>Start</button><button id="b">Start</button></div><button>Finish</button>
<script>document.getElementById('b').onclick = () => { document.getElementById('s').innerHTML = '<h1>Started</h1>'; };</script>`;

describe.skipIf(!runs)('crawl pass 4 edges, in WebKit', () => {
  let browser: Browser;
  let page: Page;
  beforeAll(async () => {
    browser = await webkit.launch();
    page = await browser.newPage();
  });
  afterAll(async () => {
    await browser?.close();
  });

  /** Pass 4 on one page, whose only control that opens something is `#o`. Returns the keys it adds. */
  const pass = async (html: string, controls: number[]) => {
    const keys: string[] = [];
    await panelPass(
      page,
      {
        replayTo: async (steps: Step[]) => {
          await page.setContent(html);
          // Clicked in the page, which costs no time. The pass's own clicks are panelStep's. No case here
          // replays a tab, whose `nth` counts inside its panel.
          for (const step of steps) await page.evaluate(`document.querySelectorAll('button')[${step.nth}].click()`);
        },
        triggers: () => Promise.resolve(controls.map(() => ({ name: 'Open', sig: 'o' }))),
        clickTrigger: async (nth: number) => (await tap(page, '#o'), nth),
        links: () => Promise.resolve([]),
        add: (o) => void keys.push(o.key),
        skip: () => undefined,
      },
      { route: '/', path: '/', base: [], only: new Set(idsOf(controls.map(() => ({ name: 'Open' })))) },
    );
    return keys;
  };

  it.each([
    ['counts a tab that flips', 'Two', ['/ › region:Panel › tab:Two']],
    ['does not count a tab that does not flip', 'Same', []],
    ['does not count a tab that hides the panel', 'Hide', []],
  ])('%s', async (_, tab, counted) => {
    expect(await pass(panelOf(['One', tab]), [0])).toEqual(['/ › region:Panel', ...counted]);
  });

  it('never clicks a tab that deletes', async () => {
    await page.evaluate('delete window.deleted');
    expect(await pass(panelOf(['One', 'Delete']), [0])).toEqual(['/ › region:Panel']);
    expect(await page.evaluate('window.deleted')).toBeUndefined();
  });

  it('follows a flow three steps and no further', async () => {
    expect(await pass(CHAIN, [])).toEqual([
      '/ › step:Start',
      '/ › step:Start › step:Begin',
      '/ › step:Start › step:Begin › step:Finish',
    ]);
  });

  it('picks the working one of two buttons of a name, and takes none that changes nothing', async () => {
    expect(await pass(TWIN, [])).toEqual(['/ › step:Start']);
  });
});
