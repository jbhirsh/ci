// The keyboard walk (keys-check.ts) in a real browser: a pass, a failure per check, and a modal.
// Skipped without WebKit (this repo's CI installs it).
import { existsSync } from 'node:fs';
import { webkit } from 'playwright';
import type { Browser, Page } from 'playwright';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { contrast, describeProblems, indicator, keyboardProblems, RING_MIN, tooFaint } from './keys-check.ts';
import type { Layer, Look } from './keys-check.ts';
import { FRAMES_AT_ONCE, sharedPage } from '../../lib/test-page.ts';

const hasBrowser = (() => {
  try {
    return existsSync(webkit.executablePath());
  } catch {
    return false;
  }
})();

const RING = 'button:focus-visible,a:focus-visible,input:focus-visible{outline:3px solid #0040c0;outline-offset:2px}';
const shell = (body: string, css = RING) =>
  `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>t</title><style>body{margin:0;background:#fff;color:#000;font:16px system-ui}${css}</style></head><body><main><h1>Games</h1>${body}</main></body></html>`;

describe.skipIf(!hasBrowser)('keyboardProblems, in a real browser', () => {
  let browser: Browser;
  let page: Page;
  beforeAll(async () => {
    browser = await webkit.launch();
    page = await browser.newPage({ viewport: { width: 402, height: 700 } });
    await page.addInitScript(FRAMES_AT_ONCE);
    await page.goto('about:blank');
  });
  afterAll(async () => {
    await browser.close();
  });
  const walk = async (html: string, opts?: { hang: number }) => {
    await page.setContent(html);
    return keyboardProblems(page, opts);
  };

  it('passes a page whose controls are all reached and show where focus is', async () => {
    expect(await walk(shell('<button>Save</button><a href="#x">Rules</a><input aria-label="Name">'))).toEqual([]);
  });

  describe('a short walk of a long list', () => {
    // the fifth card's button shows no focus, and only a walk that gets there can say so
    const cards = (extra = '', count = 8) =>
      shell(
        `<ul>${Array.from({ length: count }, (_, i) => i + 1)
          .map((n) => `<li id="c${n}"><button>Play ${n}</button>${n === 4 ? extra : ''}</li>`)
          .join('')}</ul>`,
        `${RING}#c5 button:focus-visible, #more:focus-visible{outline:none}`,
      );
    const short = async (html: string) => {
      await page.setContent(html);
      return (await keyboardProblems(page, { fewRepeats: true })).map((p) => p.where);
    };

    it('stops after three cards alike, and gives the page back', async () => {
      expect(await short(cards())).toEqual([]);
      expect(await page.evaluate('document.querySelectorAll("[inert]").length')).toBe(0);
    });

    it('walks a short group whole, as tabs are', async () => {
      expect(await short(cards('', 7))).toEqual(['button "Play 5"']);
    });

    it('is walked whole without the option', async () => {
      expect((await walk(cards())).map((p) => p.where)).toEqual(['button "Play 5"']);
    });

    it('still walks a later card whose control is of another type', async () => {
      const box = '<input id="more" type="checkbox" class="more" aria-label="More">';
      expect(await short(cards(box, 9))).toEqual(['input#more "More"']);
    });

    it('still walks a later card that holds another control', async () => {
      expect(await short(cards('<button id="more" class="more">More</button>', 9))).toEqual(['button#more "More"']);
    });
  });

  it('passes a page with nothing to tab to', async () => {
    expect(await walk(shell('<p>Just words</p>'))).toEqual([]);
  });

  it('finds a control that shows no sign of focus (2.4.7)', async () => {
    const found = await walk(shell('<button>Save</button>', 'button:focus{outline:none}'));
    expect(found).toEqual([{ criterion: '2.4.7', what: 'shows no sign of focus', where: 'button "Save"' }]);
  });

  it('finds a focus ring too faint against its background (1.4.11)', async () => {
    const found = await walk(shell('<button>Save</button>', 'button:focus-visible{outline:3px solid #e0e0e0}'));
    expect(found).toHaveLength(1);
    expect(found[0]).toMatchObject({ criterion: '1.4.11', where: 'button "Save"' });
    expect(found[0].what).toMatch(/sign of focus is 1\.\d to 1 .*needs 3 to 1/);
  });

  it('counts a ring drawn as a shadow, and measures it', async () => {
    const good = shell(
      '<button>Save</button>',
      'button{background:#eee;border:1px solid #888}button:focus-visible{outline:none;box-shadow:0 0 0 3px #0040c0}',
    );
    expect(await walk(good)).toEqual([]);
    const faint = shell(
      '<button>Save</button>',
      'button{background:#eee;border:1px solid #888}button:focus-visible{outline:none;box-shadow:0 0 0 3px #eeeeee}',
    );
    expect((await walk(faint))[0].criterion).toBe('1.4.11');
  });

  it('counts a border or a fill that changes on focus as the sign, and measures it', async () => {
    const border = (c: string) =>
      shell(
        '<input aria-label="Name">',
        `input{background:#fff;border:1px solid #888;outline:none}input:focus{border-color:${c}}`,
      );
    expect(await walk(border('#0040c0'))).toEqual([]);
    expect((await walk(border('#888888')))[0]).toMatchObject({ criterion: '2.4.7' });
    const fill = (c: string) =>
      shell(
        '<button>Save</button>',
        `button{background:#fff;border:0;outline:none}button:focus-visible{background:${c}}`,
      );
    expect(await walk(fill('#202020'))).toEqual([]);
    expect((await walk(fill('#f4f4f4')))[0]).toMatchObject({ criterion: '1.4.11' });
  });

  it('reads a ring written in oklch as the colour it is', async () => {
    const ring = (c: string) => shell('<button>Save</button>', `button:focus-visible{outline:3px solid ${c}}`);
    expect(await walk(ring('oklch(0.4 0.2 260)'))).toEqual([]);
    expect((await walk(ring('oklch(0.95 0 0)')))[0]).toMatchObject({ criterion: '1.4.11' });
  });

  it('does not judge contrast over a picture, which has no one colour behind it', async () => {
    const found = await walk(
      shell(
        '<button>Save</button>',
        'button{background-image:linear-gradient(#ddd,#eee)}button:focus-visible{outline:3px solid #e0e0e0}',
      ),
    );
    expect(found).toEqual([]);
  });

  it('starts at the top however the page was used before: a control above the last click is reached', async () => {
    await page.setContent(shell('<a href="#a">Top</a><button id="m">Middle</button><button>End</button>'));
    await page.click('#m');
    expect(await keyboardProblems(page)).toEqual([]);
  });

  it('does not judge contrast for a control drawn over a picture', async () => {
    const found = await walk(
      shell(
        '<div style="position:relative"><img alt="" style="pointer-events:none" width="200" height="100" src="data:image/gif;base64,R0lGODlhAQABAIAAAP///wAAACH5BAEAAAAALAAAAAABAAEAAAICRAEAOw=="><button style="position:absolute;left:10px;top:10px">Next</button></div>',
        'button:focus-visible{outline:3px solid #e0e0e0}',
      ),
    );
    expect(found).toEqual([]);
  });

  it("takes the browser's own focus ring as a sign, without measuring it", async () => {
    expect(await walk(shell('<button>Save</button>', ''))).toEqual([]);
  });

  it('walks through the parts of a date field, which Tab visits one by one', async () => {
    expect(await walk(shell('<input type="date" aria-label="Arrives"><button>After</button>'))).toEqual([]);
  });

  it('judges a control as focus moves on, not only the last one', async () => {
    const found = await walk(
      shell(
        '<button class="x">One</button><button>Two</button>',
        '.x:focus{outline:none}button{background:#fff;border:0}',
      ),
    );
    expect(found).toEqual([{ criterion: '2.4.7', what: 'shows no sign of focus', where: 'button.x "One"' }]);
  });

  it.each([
    ['lets a field hold Tab five times, as a date does', 5, []],
    [
      'finds a trap that holds Tab longer',
      6,
      [{ criterion: '2.1.1', what: 'is never reached by Tab', where: 'button "After"' }],
    ],
  ])('%s', async (_, times, problems) => {
    const field = (held: number) =>
      shell(
        `<script>window.n = 0</script><input aria-label="Held" onkeydown="if (event.key === 'Tab' && (window.n = (window.n || 0) + 1) <= ${held}) event.preventDefault()"><button>After</button>`,
      );
    expect(await walk(field(times))).toEqual(problems);
  });

  it('gives up on a field that never lets go after a handful of Tabs, and still judges it', async () => {
    const found = await walk(
      shell(
        '<script>window.t = 0</script><input aria-label="Stuck" onkeydown="window.t = (window.t || 0) + 1; if (event.key === \'Tab\') event.preventDefault()" style="outline:none"><button>After</button>',
      ),
    );
    expect(await page.evaluate('window.t')).toBeLessThanOrEqual(8);
    expect(found).toContainEqual({
      criterion: '2.4.7',
      what: 'shows no sign of focus',
      where: 'input "Stuck"',
    });
  });

  it('does not ask for what a closed disclosure holds, but does for its summary', async () => {
    const closed = '<details><summary>More</summary><a href="#x">Inside</a></details>';
    expect(await walk(shell(closed))).toEqual([]);
    expect(await walk(shell(closed.replace('<details>', '<details open>')))).toEqual([]);
  });

  it('finds a control Tab never reaches: a div that acts as a button (2.1.1)', async () => {
    const found = await walk(shell('<button>Save</button><div role="button">Fake</div>'));
    expect(found).toEqual([{ criterion: '2.1.1', what: 'is never reached by Tab', where: 'div "Fake"' }]);
  });

  it('finds a trap: focus that cannot leave a field (2.1.2 / 2.1.1)', async () => {
    const trap = shell('<input aria-label="Trap" onblur="setTimeout(() => this.focus(), 0)"><button>After</button>');
    const found = await walk(trap);
    expect(found.some((p) => p.criterion === '2.1.1' && p.where.startsWith('button'))).toBe(true);
  });

  it('does not ask for the other radios or tabs of a group: the arrow keys move them', async () => {
    const group =
      '<div role="radiogroup" aria-label="Size"><input type="radio" name="s" aria-label="S" checked><input type="radio" name="s" aria-label="M"></div>' +
      '<div role="tablist"><button role="tab" tabindex="0">A</button><button role="tab" tabindex="-1">B</button></div>';
    expect(await walk(shell(group))).toEqual([]);
  });

  it('counts the sign on a child that fills the control (a card whose picture is ringed)', async () => {
    const css =
      'button{outline:none;display:block;width:200px}button .pic{display:block;height:100px;outline:0 solid #000}button:focus-visible .pic{outline:3px solid #000;outline-offset:2px}';
    expect(await walk(shell('<button><span class="pic"></span>Card</button>', css))).toEqual([]);
  });

  it('does not count the sign on a small child: a tiny dot ringed is not where focus is', async () => {
    const css =
      'button{outline:none;display:block;width:200px;height:100px}button .dot{display:block;width:6px;height:6px;outline:0 solid #000}button:focus-visible .dot{outline:3px solid #000}';
    const found = await walk(shell('<button><span class="dot"></span>Card</button>', css));
    expect(found.map((p) => p.criterion)).toEqual(['2.4.7']);
  });

  it('asks only for what is inside an open modal, and not for the page behind it', async () => {
    const modal = `<button>Behind</button><div id="m" role="dialog" aria-modal="true" aria-label="Edit"><button>Done</button></div>
<script>document.addEventListener('keydown', (e) => { if (e.key === 'Escape') { document.getElementById('m').remove(); document.querySelector('button').focus(); } });</script>`;
    expect(await walk(shell(modal))).toEqual([]);
  });

  it('finds a modal that Escape does not close (2.1.2)', async () => {
    const stuck = '<div role="dialog" aria-modal="true" aria-label="Edit"><button>Done</button></div>';
    const found = await walk(shell(stuck), { hang: 50 });
    const why = 'Escape was pressed on button "Done" inside it, and nothing called preventDefault';
    expect(found).toEqual([
      { criterion: '2.1.2', what: `does not close when Escape is pressed (${why})`, where: 'div "Edit"' },
    ]);
  });

  /**
   * A sheet that hears Escape only while focus is in it, whose button takes `focus()` late. The link
   * after it takes the walk's focus out.
   */
  const lateFocus = (calls: number) =>
    shell(
      `<button id="o">Open</button><div id="m" role="dialog" aria-modal="true" aria-label="Edit"><button id="d">Done</button></div><a href="#x">Rules</a>
<script>{ // a block: the shared page keeps the window
const d = document.getElementById('d'); let left = ${calls}; d.focus = (o) => { if (--left < 0) HTMLElement.prototype.focus.call(d, o); };
document.getElementById('m').addEventListener('keydown', (e) => { if (e.key === 'Escape') { document.getElementById('m').remove(); document.getElementById('o').focus(); } }); }</script>`,
    );

  it('waits for focus to get inside the modal before it presses Escape', async () => {
    expect(await walk(lateFocus(5))).toEqual([]);
  });

  it('says so when focus never got inside a modal that stayed open', async () => {
    const found = await walk(lateFocus(Number.MAX_SAFE_INTEGER), { hang: 50 });
    expect(found[0].what).toBe(
      'does not close when Escape is pressed (focus never got inside it: Escape was pressed on the page, and nothing called preventDefault)',
    );
  });

  it('asks the sheet that replaced a loading one, not the node that is gone', async () => {
    const swapped = `<div role="dialog" aria-modal="true" aria-label="Loading"><button id="d">Wait</button></div><a href="#x">Rules</a>
<script>{ const d = document.getElementById('d'); d.focus = () => { d.parentElement.outerHTML = '<div role="dialog" aria-modal="true" aria-label="Edit"><button>Done</button></div>'; }; }</script>`;
    const found = await walk(shell(swapped), { hang: 50 });
    expect(found.at(-1)).toMatchObject({ where: 'div "Edit"' });
    expect(found.at(-1)?.what).toMatch(/^does not close when Escape is pressed/);
  });

  it('does not wait for focus where no control is on its way', async () => {
    const spy = vi.spyOn(page, 'waitForFunction');
    try {
      await walk(
        shell(
          `<div role="dialog" aria-modal="true" aria-label="Size"><input type="radio" aria-label="Small"><button disabled>Save</button></div>`,
        ),
        { hang: 50 },
      );
      expect(spy).toHaveBeenCalledTimes(1);
    } finally {
      spy.mockRestore();
    }
  });

  it('presses no Escape on a modal that closed while it was being walked', async () => {
    const closing = `<div id="m" role="dialog" aria-modal="true" aria-label="Edit"><button>Done</button></div>
<script>document.getElementById('m').addEventListener('focusout', (e) => e.currentTarget.remove());</script>`;
    const found = await walk(shell(closing), { hang: 50 });
    expect(found.filter((p) => p.criterion === '2.1.2')).toEqual([]);
  });

  it('says so when the key was taken, or another dialog came up over the modal', async () => {
    const taken = `<div id="m" role="dialog" aria-modal="true" aria-label="Edit"><button>Done</button></div>
<script>document.addEventListener('keydown', (e) => { if (e.key !== 'Escape') return; e.preventDefault(); document.body.insertAdjacentHTML('beforeend', '<div role="dialog" aria-modal="true" aria-label="Discard?"><button>Keep</button></div>'); });</script>`;
    const found = await walk(shell(taken), { hang: 50 });
    expect(found[0].what).toBe(
      'does not close when Escape is pressed (Escape was pressed on button "Done" inside it, something called preventDefault, then div "Discard?" opened over it)',
    );
  });

  it('judges a control that left the page against no other', async () => {
    // B wraps focus round to A and goes. A looks unfocused as B looks focused, so B set against A shows no sign
    const page = `<style>#a { background: #000; color: #fff } #b { background: #fff; outline: none } #b:focus { background: #000 }</style>
<button id="a">A</button><button id="b">B</button>
<script>{ const b = document.getElementById('b'); b.addEventListener('keydown', (e) => { if (e.key !== 'Tab') return; e.preventDefault(); document.getElementById('a').focus(); b.remove(); }); }</script>`;
    expect(await walk(shell(page))).toEqual([]);
  });

  it('walks every control of a long page', async () => {
    // the walk's own cap on stops is held below, on a page that answers as told
    expect(await walk(shell('<button>Save</button>'.repeat(10)))).toEqual([]);
  });

  it('finds a dark ring too faint on black', async () => {
    const dark = 'body{background:#000;color:#fff}button{background:#000;color:#fff;border:0}';
    const found = await walk(shell('<button>Save</button>', `${dark}button:focus-visible{outline:3px solid #0a0a0a}`));
    expect(found[0]).toMatchObject({ criterion: '1.4.11' });
  });

  it('does not count a fill one step off as a sign of focus', async () => {
    const css = 'button{background:#808080;border:0;outline:none}button:focus-visible{background:#818080}';
    const found = await walk(shell('<button>Save</button>', css));
    expect(found[0]).toMatchObject({ criterion: '2.4.7' });
  });

  it.each([
    ['a modal', 'dialog', 10_000],
    ['an alert dialog', 'alertdialog', 1000],
  ])('gives %s its time to go before calling it stuck', async (_, role, timeout) => {
    const waits = async () => {
      // the limit asked for is what is held: waiting it out would take the alert dialog's whole second
      const spy = vi.spyOn(page, 'waitForFunction').mockResolvedValue(undefined);
      await walk(
        shell(
          `<button id="o">Open</button><div id="m" role="${role}" aria-modal="true" aria-label="Edit"><button>Done</button></div>
<script>document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && ${role === 'dialog'}) { document.getElementById('m').remove(); document.getElementById('o').focus(); } });</script>`,
        ),
      );
      const options = spy.mock.calls.map((call) => call[2]);
      spy.mockRestore();
      return options;
    };
    expect(await waits()).toEqual([{ timeout }]);
  });

  it('passes a modal Escape closes with focus handed to a control, and finds one that drops it', async () => {
    const closes = (focusOpener: boolean) =>
      shell(
        `<button id="o">Open</button><div id="m" role="dialog" aria-modal="true" aria-label="Edit"><button>Done</button></div>
<script>document.addEventListener('keydown', (e) => { if (e.key === 'Escape') { document.getElementById('m').remove(); ${focusOpener ? "document.getElementById('o').focus();" : 'document.activeElement.blur();'} } });</script>`,
      );
    expect(await walk(closes(true))).toEqual([]);
    expect(await walk(closes(false))).toEqual([
      {
        criterion: '2.1.2',
        what: 'closed with Escape, but focus fell to the page instead of a control',
        where: 'the closed modal',
      },
    ]);
  });

  it('asks only the modal on top to close, when one is open over another', async () => {
    const nested = `<button id="o">Open</button>
<div id="a" role="dialog" aria-modal="true" aria-label="Outer"><button id="b">Inner opener</button></div>
<div id="c" role="dialog" aria-modal="true" aria-label="Inner"><button id="d">Done</button></div>
<script>document.addEventListener('keydown', (e) => { if (e.key === 'Escape') { document.getElementById('c').remove(); document.getElementById('b').focus(); } });</script>`;
    expect(await walk(shell(nested))).toEqual([]);
  });

  it('lets a confirmation that has to be answered (an alert dialog) stay open on Escape', async () => {
    const alert = '<div role="alertdialog" aria-modal="true" aria-label="Time\'s up"><button>Reset</button></div>';
    // the short limit ends the wait for it to go, which is a second on a real page
    expect(await walk(shell(alert), { hang: 50 })).toEqual([]);
  });
});

describe('the cap on stops', () => {
  it('is twice the controls and twenty more, where focus never comes round again', async () => {
    let tabs = 0;
    const page = {
      // no modal, fifty controls, a new stop at every Tab, and none left unreached
      evaluate: (script: string) => {
        if (script.endsWith('!== null')) return Promise.resolve(false);
        if (script.includes('return window.__keysExpected.length')) return Promise.resolve(50);
        if (script.includes('window.__keysPrev = e')) return Promise.resolve({ stop: 'new', off: null, on: null });
        return Promise.resolve(script.includes('filter((e) => !window.__keysSeen.has(e))') ? [] : undefined);
      },
      keyboard: {
        press: () => {
          tabs++;

          return Promise.resolve();
        },
      },
    };
    expect(await keyboardProblems(page as never)).toEqual([]);
    expect(tabs).toBe(120);
  });
});

describe('describeProblems', () => {
  it('writes one line for each problem, with its criterion', () => {
    expect(
      describeProblems([
        { criterion: '2.4.7', what: 'shows no sign of focus', where: 'button "Save"' },
        { criterion: '2.1.1', what: 'is never reached by Tab', where: 'div "Fake"' },
      ]),
    ).toBe('WCAG 2.4.7: button "Save" shows no sign of focus\nWCAG 2.1.1: div "Fake" is never reached by Tab');
    expect(describeProblems([])).toBe('');
  });
});

const layer = (over: Partial<Layer> = {}): Layer => ({
  outline: null,
  shadows: [],
  border: [0, 0, 0, 0],
  background: [255, 255, 255, 1],
  underline: false,
  behind: [255, 255, 255, 1],
  ...over,
});
const look = (...layers: Layer[]): Look => ({ who: 'button', image: false, layers });

describe('contrast', () => {
  it('is 21 for black on white, 1 for the same colour, and ignores which comes first', () => {
    expect(contrast([0, 0, 0, 1], [255, 255, 255, 1])).toBeCloseTo(21, 5);
    expect(contrast([255, 255, 255, 1], [0, 0, 0, 1])).toBeCloseTo(21, 5);
    expect(contrast([9, 9, 9, 1], [9, 9, 9, 1])).toBe(1);
  });
  it('draws a see-through top colour over the one under it', () => {
    expect(contrast([0, 0, 0, 0], [255, 255, 255, 1])).toBe(1);
  });
});

describe('tooFaint', () => {
  it('is for a ratio under the least, and not for one at it', () => {
    expect(RING_MIN).toBe(3);
    expect(tooFaint(2.99)).toBe(true);
    expect(tooFaint(3)).toBe(false);
    expect(tooFaint(3.01)).toBe(false);
  });
});

describe('indicator', () => {
  const blue: [number, number, number, number] = [0, 64, 192, 1];
  const white: [number, number, number, number] = [255, 255, 255, 1];
  it('takes an outline, a shadow that is new, a border or a fill that changed, an underline', () => {
    expect(indicator(look(layer({ outline: blue })), look(layer()))).toEqual({
      sign: blue,
      against: white,
    });
    const ring = { text: '0 0 0 3px blue', color: blue };
    expect(indicator(look(layer({ shadows: [ring] })), look(layer()))).toMatchObject({
      sign: blue,
    });
    expect(indicator(look(layer({ border: blue })), look(layer()))).toMatchObject({ sign: blue });
    expect(indicator(look(layer({ background: [0, 0, 0, 1] })), look(layer()))).toMatchObject({
      sign: [0, 0, 0, 1],
    });
    expect(indicator(look(layer({ underline: true })), look(layer()))).toBe('text');
  });
  it("takes the browser's own ring as a sign whatever else changes, and measures none of it", () => {
    const faint = { text: 'x', color: [250, 250, 250, 1] as [number, number, number, number] };
    expect(indicator(look(layer({ outline: 'auto', shadows: [faint] })), look(layer()))).toBe('text');
  });
  it('finds nothing when nothing changed, or a shadow that was there all along', () => {
    const ring = {
      text: '0 1px 2px black',
      color: [0, 0, 0, 0.2] as [number, number, number, number],
    };
    expect(indicator(look(layer()), look(layer()))).toBeNull();
    expect(indicator(look(layer({ shadows: [ring] })), look(layer({ shadows: [ring] })))).toBeNull();
    expect(indicator(look(layer({ underline: true })), look(layer({ underline: true })))).toBeNull();
  });
  it('ignores a shadow that cannot be seen, and a border with no colour', () => {
    const clear = {
      text: '0 0 0 3px transparent',
      color: [0, 0, 0, 0] as [number, number, number, number],
    };
    expect(indicator(look(layer({ shadows: [clear] })), look(layer()))).toBeNull();
    expect(indicator(look(layer({ border: [9, 9, 9, 0] })), look(layer({ border: [0, 0, 0, 0] })))).toBeNull();
  });
  it('counts a shadow that is not among the ones the control had', () => {
    const had = {
      text: '0 1px 2px black',
      color: [0, 0, 0, 0.2] as [number, number, number, number],
    };
    const ring = {
      text: '0 0 0 3px blue',
      color: [0, 64, 192, 1] as [number, number, number, number],
    };
    expect(indicator(look(layer({ shadows: [had, ring] })), look(layer({ shadows: [had] })))).toMatchObject({
      sign: [0, 64, 192, 1],
    });
    expect(indicator(look(layer({ shadows: [ring] })), look(layer({ shadows: [had] })))).toMatchObject({
      sign: [0, 64, 192, 1],
    });
  });
  it('takes the strongest of several signs, and one drawn by an element around the control', () => {
    const faint = {
      text: '0 0 0 3px pale',
      color: [230, 238, 250, 1] as [number, number, number, number],
    };
    const found = indicator(look(layer({ shadows: [faint] }), layer({ border: blue })), look(layer(), layer()));
    expect(found).toMatchObject({ sign: blue });
  });
});

describe.skipIf(!hasBrowser)('a field whose box draws the focus sign', () => {
  const fresh = sharedPage({ width: 402, height: 700 }, { framesAtOnce: true });
  it('counts the sign on the label around an input, and on a border beside a faint halo', async () => {
    const page = await fresh();
    const run = async (html: string) => {
      await page.setContent(html);
      return keyboardProblems(page);
    };
    expect(
      await run(
        shell(
          '<label class="b"><input aria-label="Players"></label>',
          '.b{display:inline-block;border:2px solid #888;background:#fff}.b:focus-within{border-color:#0040c0}input{border:0;outline:none;background:#fff}',
        ),
      ),
    ).toEqual([]);
    expect(
      await run(
        shell(
          '<input aria-label="Search">',
          'input{background:#fff;border:1px solid #888;outline:none;box-shadow:0 1px 2px rgba(0,0,0,.2)}input:focus{border-color:#0040c0;box-shadow:0 1px 2px rgba(0,0,0,.2),0 0 0 3px #dbe6fa}',
        ),
      ),
    ).toEqual([]);
  });
});

describe.skipIf(!hasBrowser)('a page that acts on the next frame', () => {
  // real frames, as whether the walk waits for them is what is under test
  const fresh = sharedPage({ width: 402, height: 700 });
  const walk = async (html: string) => {
    const page = await fresh();
    await page.setContent(html);
    return keyboardProblems(page);
  };

  it('finds a trap that takes focus back after the next frame, not only at once', async () => {
    const trap = shell(
      '<input aria-label="Trap" onblur="requestAnimationFrame(() => this.focus())"><button>After</button>',
    );
    const found = await walk(trap);
    expect(found.some((p) => p.criterion === '2.1.1' && p.where.startsWith('button'))).toBe(true);
  });

  it('waits for a modal that goes some frames after Escape, as a sheet sliding away does', async () => {
    // frames, not a timer: nothing is left pending once the walk has seen the modal gone
    const slow = shell(
      `<button id="o">Open</button><div id="m" role="dialog" aria-modal="true" aria-label="Edit"><button>Done</button></div>
<script>document.addEventListener('keydown', (e) => { if (e.key !== 'Escape') return; let left = 10; const step = () => { if (--left) return requestAnimationFrame(step); document.getElementById('m').remove(); document.getElementById('o').focus(); }; requestAnimationFrame(step); });</script>`,
    );
    expect(await walk(slow)).toEqual([]);
  });
});
