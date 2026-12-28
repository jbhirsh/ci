// Covering layers, stuck pop-up footers and reduced motion, in a real WebKit page. Each
// has the page that raised a false finding, and one that must still fail. The same rules'
// edges follow on hand-made screens.
import { existsSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { webkit } from 'playwright';
import { describe, expect, it } from 'vitest';
import { motionLengths } from './motion.ts';
import { centred, lint, overlapping } from './rules.ts';
import type { Box, Item } from './types.ts';
import { oneRule, sharedCapture } from './test-capture.ts';

const read = sharedCapture();
const hasBrowser = (() => {
  try {
    return existsSync(webkit.executablePath());
  } catch {
    return false;
  }
})();

async function screenOf(body: string, ink = false) {
  const f = path.join(mkdtempSync(path.join(tmpdir(), 'covers-')), 'index.html');
  writeFileSync(
    f,
    `<!doctype html><html lang="en"><meta charset="utf-8"><title>t</title><body style="margin:0;font:16px/24px system-ui">${body}`,
  );
  return (await read(`file://${f}`, { height: 400, ink })).screen;
}

describe.skipIf(!hasBrowser)('centring under a floating button, in a real browser', () => {
  // a section makes the page one with components, so only they are reviewed and the button is not one
  const chip = (padding: string) =>
    `<section aria-label="Setup"><div style="height:300px"></div><button style="display:block;margin-left:300px;width:64px;height:24px;padding:${padding};border:0;background:#dde;font:600 12px system-ui">p.3</button></section>`;
  const float =
    '<button style="position:fixed;left:340px;top:318px;z-index:5;width:110px;height:44px;border:0;background:#06c;color:#fff;box-shadow:0 2px 8px #000">Ask</button>';
  const centring = async (body: string) =>
    lint(await screenOf(body, true))
      .filter((f) => f.rule === 'centred')
      .map((f) => f.title);

  it('does not read the button over the chip as the chip\u2019s ink', async () => {
    expect(await centring(`<main>${chip('0')}</main>${float}`)).toEqual([]);
  });

  it('passes a wide button the floating one lies wholly inside', async () => {
    const save =
      '<section aria-label="Setup"><div style="height:300px"></div><button style="display:block;width:380px;height:56px;padding:0;border:0;background:#dde;font:600 14px system-ui">Save</button></section>';
    const inside =
      '<button style="position:fixed;left:290px;top:306px;z-index:5;width:80px;height:44px;border:0;background:#06c;color:#fff;box-shadow:0 2px 8px #000">Ask</button>';
    expect(await centring(`<main>${save}</main>${inside}`)).toEqual([]);
  });

  it('still fails an off-centre chip the button only touches at a corner', async () => {
    const corner = float.replace('left:340px;top:318px', 'left:363px;top:323px');
    expect(await centring(`<main>${chip('0 0 0 20px')}</main>${corner}`)).not.toEqual([]);
  });

  it.each(['position:static', 'position:fixed', 'position:absolute;z-index:2;box-shadow:0 2px 8px #000'])(
    'still fails an off-centre word in a painted bar with %s',
    async (place) => {
      const bar = `<main><div style="${place};bottom:0;left:0;display:flex;align-items:center;width:300px;height:60px;background:#eee"><span style="position:relative;top:8px;margin-left:16px">Total</span></div></main>`;
      expect(await centring(bar)).not.toEqual([]);
    },
  );

  it('still fails a chip that is off centre with nothing over it', async () => {
    expect(await centring(`<main>${chip('0 0 0 20px')}</main>`)).not.toEqual([]);
  });
});

describe.skipIf(!hasBrowser)('text scrolling under a footer stuck in a pop-up, in a real browser', () => {
  // a last line that ends partway down the footer, with more below to scroll to
  const popup = (position: string) =>
    `<div role="dialog" aria-label="About" style="margin:20px;border:1px solid;height:300px;overflow-y:auto"><div style="height:150px"></div><p style="margin:0;padding:0 8px">${'Claim routes across the map. '.repeat(6)}</p><div style="height:400px"></div><div style="${position};bottom:0;height:60px"><button style="display:block;margin:0 auto;width:44px;height:44px">Next</button></div></div>`;
  // the ink is read only for words that run into something
  const runsInto = async (body: string, ink = false) =>
    overlapping(await screenOf(body, ink))
      .map((f) => f.title)
      .filter((t) => t.includes('runs into'));

  it('passes words that scrolling gets out from under it', async () => {
    expect(await runsInto(popup('position:sticky'))).toEqual([]);
  });

  it('passes them when the whole pop-up is fixed over the page', async () => {
    expect(await runsInto(`<div style="position:fixed;inset:0">${popup('position:sticky')}</div>`)).toEqual([]);
  });

  it('passes them when the pop-up that scrolls is itself fixed', async () => {
    const fixed = popup('position:sticky').replace('margin:20px', 'position:fixed;left:20px;right:20px;top:20px');
    expect(await runsInto(fixed)).toEqual([]);
  });

  it('still fails words a button is laid over for good', async () => {
    expect(
      await runsInto(
        '<div style="position:relative;width:300px"><p style="margin:0">Claim routes across the whole map.</p><button style="position:relative;display:block;margin-top:-9px;width:80px;height:44px">Next</button></div>',
        true,
      ),
    ).not.toEqual([]);
  });
});

describe.skipIf(!hasBrowser)('what counts as stuck, in a real browser', () => {
  const pinned = async (body: string) => (await screenOf(body)).items.find((i) => i.label === '"Edit"')?.pinned;
  const edit = '<button style="position:sticky;top:0;width:120px;height:44px">Edit</button>';

  it('a sticky button in a box with nothing to scroll is not', async () => {
    expect(
      await pinned(`<div style="height:40px"></div><div style="overflow:hidden">${edit}<p>Notes</p></div>`),
    ).toBeUndefined();
  });

  it('one stuck to the window from inside a clipping box is', async () => {
    const body = `<div style="overflow:clip">${edit}<div style="height:900px"></div></div><script>scrollTo(0, 100)</script>`;
    expect(await pinned(body)).toBe('top');
  });
});

describe.skipIf(!hasBrowser)('the motion a reduced-motion style leaves, in a real browser', () => {
  const motion = async (duration: string) =>
    oneRule(
      await screenOf(`<main><button style="width:80px;height:44px;transition:opacity ${duration}">Go</button></main>`),
      'motion',
    ).map((f) => f.measured);

  it('says nothing about a 0.01ms transition', async () => {
    expect(await motion('0.01ms')).toEqual([]);
  });

  it('still warns about one too quick to read', async () => {
    expect(await motion('50ms')).toHaveLength(1);
  });
});

const piece = (id: string, box: Box, over: Partial<Item> = {}): Item => ({
  id,
  label: id,
  key: id,
  kind: 'box',
  box,
  ...over,
});

// a button from 10 to 110 across and 10 to 50 down, its word 6px right of the middle
const button = piece('button', { x: 10, y: 10, w: 100, h: 40 });
const word = piece(
  'word',
  { x: 40, y: 20, w: 40, h: 20 },
  { kind: 'text', container: 'button', ink: { x: 46, y: 25, w: 40, h: 10 }, centres: { x: true, y: true } },
);

/** Whether the off-centre word is still judged with `other` in the picture. */
const judged = (other: Box, over: Partial<Item>) =>
  centred({ width: 402, height: 300, items: [button, word] }, [button, word, piece('other', other, over)]).length === 1;

const floating = { floating: true, layers: ['menu'] };
const beside: Box = { x: 100, y: 20, w: 40, h: 20 };
const around: Box = { x: 0, y: 0, w: 200, h: 100 };
const inside: Box = { x: 20, y: 15, w: 20, h: 20 };

describe('centred: what counts as painted over the box', () => {
  it('skips a box under a floating layer or a stuck bar of another', () => {
    expect(judged(beside, floating)).toBe(false);
    expect(judged(beside, { pinned: 'bottom' })).toBe(false);
  });

  it('judges a box beside an ordinary piece, or one in its own floating layer', () => {
    expect(judged(beside, {})).toBe(true);
    expect(judged(beside, { floating: true })).toBe(true);
  });

  it('judges a box inside the layer or bar that holds it', () => {
    expect(judged(around, floating)).toBe(true);
    expect(judged(around, { pinned: 'bottom' })).toBe(true);
  });

  it("takes a layer inside the box as its own part, and a stuck bar inside it as the page's", () => {
    expect(judged(inside, floating)).toBe(true);
    expect(judged(inside, { pinned: 'bottom' })).toBe(false);
  });

  it.each([
    ['the right', { x: 108, y: 20, w: 40, h: 20 }, { x: 107, y: 20, w: 40, h: 20 }],
    ['below', { x: 40, y: 48, w: 40, h: 40 }, { x: 40, y: 47, w: 40, h: 40 }],
  ])('needs more than 2px of overlap from %s', (_side, two, three) => {
    expect(judged(two, floating)).toBe(true);
    expect(judged(three, floating)).toBe(false);
  });
});

describe('motionLengths: the shortest motion anyone sees', () => {
  const run = (ms: number) =>
    motionLengths({
      width: 402,
      height: 300,
      items: [],
      motion: [{ what: 'transition', target: 'a button', ms, box: beside }],
    });

  it('warns from 1ms, and not under it', () => {
    expect(run(1)).toHaveLength(1);
    expect(run(0.99)).toEqual([]);
  });
});
