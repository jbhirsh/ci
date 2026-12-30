// The owner's screens in real WebKit, against a small app. It has a sheet that loads late and a
// sheet over a sheet. It has an edit mode, pages only the owner has and a button never to press.
// Each crawl runs once, and each of her screens is replayed once, for all the tests to read.

import { existsSync } from 'node:fs';
import { webkit } from 'playwright';
import type { Browser, Page as Real } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { crawl, onPages, replay } from './crawl.ts';
import type { Crawl } from './crawl.ts';
import { openNow } from './triggers.ts';
import type { Owner } from './owner.ts';

const runs = Boolean(process.env.CI) || existsSync(webkit.executablePath());
const ORIGIN = 'http://app.test';

// One page app. `be()` makes it the owner's, as an app's session event would. The sheet's contents
// arrive after a response, which is what `settled` waits for.
const APP = `<!doctype html><main></main><script>
let owner = false;
window.pressed = [];
const main = document.querySelector('main');
const button = (name, run, popup) => {
  const b = document.createElement('button');
  b.textContent = name;
  if (popup) b.setAttribute('aria-haspopup', 'dialog');
  b.onclick = run;
  return b;
};
const sheet = (name, fill) => {
  const d = document.createElement('div');
  d.setAttribute('role', 'dialog');
  d.setAttribute('aria-label', name);
  d.style.cssText = 'position:fixed;inset:0;background:white';
  main.before(d);
  return fill(d);
};
const edit = () => sheet('Edit game', async (d) => {
  document.body.dataset.busy = '1';
  await fetch('/sheet');
  d.append(
    button('Players', () => sheet('Players', (p) => p.append('how many', teams())), true),
    button('Edit cards', (e) => { e.target.replaceWith('cards', button('Done', () => {})); }),
    button('Delete game', () => window.pressed.push('delete')),
    button('Close', () => d.remove()),
    Object.assign(document.createElement('a'), { href: '/plays', textContent: 'Play log' }),
  );
  delete document.body.dataset.busy;
});
// Three sheets down, so its edit mode is a fifth tap, the only kind taken that far.
const teams = () => button('Teams', () => sheet('Teams', (t) => t.append(colours())), true);
const colours = () => button('Colours', () => sheet('Colours', (c) => c.append(
  button('Edit colours', (e) => { e.target.replaceWith('colours', button('Edit more', () => {})); }),
  button('Shades', () => sheet('Shades', (s) => s.append('dark')), true),
)), true);
// A visitor's button that arrives after its sheet.
const late = async (d) => {
  document.body.dataset.busy = '1';
  await fetch('/sheet');
  d.append(button('Share', () => {}));
  delete document.body.dataset.busy;
};
const draw = () => {
  main.replaceChildren();
  if (location.pathname === '/stats') {
    if (!owner) return history.replaceState(null, '', '/'), draw();
    main.append(Object.assign(document.createElement('h1'), { textContent: 'Stats' }));
    return;
  }
  if (location.pathname === '/drafts') {
    main.append(owner ? button('Draft', () => sheet('Draft', (d) => d.append('text')), true) : 'nothing here');
    return;
  }
  if (location.pathname === '/plays') {
    if (!owner) return history.replaceState(null, '', '/'), draw();
    main.append(Object.assign(document.createElement('h1'), { textContent: 'Plays' }), button('Log a play', () => sheet('Log', (d) => d.append('who')), true));
    return;
  }
  main.append(
    button('About', () => sheet('About', (d) => late(d)), true),
    button('Help', () => sheet('Help', (d) => {
      d.append('help');
      const hers = () => d.append(button('Edit help', () => sheet('Help text', (t) => t.append('words')), true));
      if (owner) hers(); else addEventListener('owner', hers, { once: true });
    }), true),
    button('Rules', () => {
      for (const name of ['One', 'Two']) {
        const s = document.createElement('section');
        s.setAttribute('aria-label', name);
        s.textContent = name;
        document.body.append(s);
      }
    }),
  );
  main.lastChild.setAttribute('aria-expanded', 'false');
  if (owner) main.append(
    button('Edit game', edit, true),
    Object.assign(document.createElement('a'), { href: '/stats', textContent: 'Stats' }),
  );
};
addEventListener('popstate', draw);
window.be = () => { owner = true; draw(); dispatchEvent(new Event('owner')); };
draw();
</script>`;

const settled = async (page: unknown): Promise<void> => {
  await (page as Real).waitForFunction(() => !document.body.dataset.busy);
};
const OWNER: Owner = {
  switch: async (page) => {
    await page.evaluate('window.be()');
  },
  settled,
  // No link leads here.
  paths: ['/drafts'],
};

/** Her screens, as the crawl keys them. */
const HERS = [
  '/ › as:owner',
  '/ › dialog:Edit game › as:owner',
  '/ › dialog:Edit game › dialog:Players › as:owner',
  '/ › dialog:Edit game › dialog:Players › dialog:Teams › as:owner',
  '/ › dialog:Edit game › dialog:Players › dialog:Teams › dialog:Colours › as:owner',
  // A fifth tap: an Edit button, but not the pop-up beside it, nor anything after.
  '/ › dialog:Edit game › dialog:Players › dialog:Teams › dialog:Colours › mode:Edit colours › as:owner',
  '/ › dialog:Edit game › mode:Edit cards › as:owner',
  '/plays › as:owner',
  '/plays › dialog:Log › as:owner',
  '/drafts › as:owner',
  '/stats › as:owner',
  '/ › dialog:Help › as:owner',
  '/ › dialog:Help › dialog:Help text › as:owner',
  '/drafts › dialog:Draft › as:owner',
];

describe.skipIf(!runs)('the owner crawl, in WebKit', () => {
  let browser: Browser;
  let visitor: Crawl;
  let found: Crawl;
  let together: Crawl;
  /** what each of her screens showed when replayed, or why it could not be */
  const replayed = new Map<string, unknown>();

  /** A page that the app answers, with no server. */
  async function appPage(): Promise<Real> {
    const page = await browser.newPage();
    await page.route('**/*', (route) =>
      route.fulfill({ contentType: 'text/html', body: route.request().url().endsWith('/sheet') ? 'ok' : APP }),
    );
    return page;
  }

  beforeAll(async () => {
    browser = await webkit.launch();
    const [one, two, ...three] = await Promise.all([0, 1, 2, 3, 4].map(appPage));
    [visitor, found, together] = await Promise.all([
      crawl(one, ORIGIN),
      crawl(two, ORIGIN, { owner: OWNER }),
      crawl(three[0], ORIGIN, { owner: OWNER, more: three.slice(1) }),
    ]);
    await onPages(await Promise.all([0, 1, 2, 3].map(appPage)), HERS, async (page, key) => {
      try {
        const o = found.offered.find((one) => one.key === key)!;
        await replay(page, ORIGIN, o.path, { steps: o.steps, seams: { owner: OWNER } });
        const open = (await openNow(page)).map((p) => p.name);
        replayed.set(key, { open, pressed: await page.evaluate('window.pressed') });
      } catch (error) {
        replayed.set(key, String(error));
      }
    });
  }, 120_000);
  afterAll(async () => {
    await browser?.close();
  });

  it('finds the same, in the same order, on three pages as on one', () => {
    expect(together).toEqual(found);
  });

  it('offers her screens beside the visitor ones, which are untouched', () => {
    const keys = found.offered.map((o) => o.key);
    expect(keys.slice(0, visitor.offered.length)).toEqual(visitor.offered.map((o) => o.key));
    expect(keys.slice(visitor.offered.length).sort()).toEqual([...HERS].sort());
  });

  it.each(HERS)('replays %s', (key) => {
    const o = found.offered.find((one) => one.key === key)!;
    expect(replayed.get(key)).toEqual({
      open: o.open.filter((p) => p.role === 'dialog').map((p) => p.name),
      pressed: [],
    });
  });
});
