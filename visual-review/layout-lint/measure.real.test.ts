// MEASURE (measure.ts) runs inside a page, so only a real browser tests it. Small pages, no app;
// skipped without a browser.
import { existsSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { webkit } from 'playwright';
import { beforeAll, describe, expect, it } from 'vitest';
import { lint, matchesMock } from './rules.ts';
import { sharedCapture } from './test-capture.ts';

const read = sharedCapture();
// WebKit, as an iPhone draws, and only WebKit: these run where it is installed (this repo's CI installs it)
const webkitThere = (() => {
  try {
    return existsSync(webkit.executablePath());
  } catch {
    return false;
  }
})();
const hasBrowser = webkitThere;
const page = (body: string) => {
  const f = path.join(mkdtempSync(path.join(tmpdir(), 'ms-')), 'index.html');
  writeFileSync(
    f,
    `<!doctype html><meta charset="utf-8"><body style="margin:0;font:14px system-ui;background:#000;color:#fff">${body}`,
  );
  return f;
};
const measure = async (body: string, width = 402) =>
  (await read(`file://${page(body)}`, { width, height: 300, fits: true })).screen;
/** `measure` for a page as tall as a phone's screen, or taller. */
const measureLong = async (body: string) => (await read(`file://${page(body)}`, { height: 600 })).screen;
const rules = (s: Awaited<ReturnType<typeof measure>>) => lint(s).map((f) => f.rule);

describe.skipIf(!hasBrowser)('measure, in a real browser', () => {
  it.each([
    ['fails uneven', '0 40px 0 2px', true],
    ['passes even', '0 12px', false],
  ])('%s padding inside a small painted card', async (_, inside, padded) => {
    const card = (pad: string) =>
      `<div style="margin:20px;display:flex;gap:8px;height:30px;align-items:center;background:#333;border-radius:10px;width:120px;padding:${pad}"><span>One</span><span>Two</span></div>`;
    expect(rules(await measure(card(inside))).includes('padded')).toBe(padded);
  });

  it("measures an empty field's placeholder as text", async () => {
    const field = await measure(
      '<input placeholder="Search games..." style="margin:20px;width:300px;height:36px;padding:0 12px;border:1px solid #555;background:#111;color:#fff;font:14px system-ui">',
    );
    const words = field.items.filter((i) => i.kind === 'text' && i.label === '"Search games..."');
    expect(words).toHaveLength(1);
    expect(words[0].box.x).toBeGreaterThan(20 + 12);
    expect(words[0].box.w).toBeGreaterThan(60);
  });

  it('measures no placeholder in a field with a value, which draws none', async () => {
    const filled = await measure(
      '<input value="catan" placeholder="Search games..." style="margin:20px;width:300px;height:36px;font:14px system-ui">',
    );
    expect(filled.items.some((i) => i.label === '"Search games..."')).toBe(false);
  });

  it("wraps a text area's placeholder at the area's width, from its top", async () => {
    const words = 'e.g. a chill dog-friendly weekend near the coast, with a couple of good food stops';
    const s = await measure(
      `<textarea rows="3" placeholder="${words}" style="display:block;box-sizing:border-box;margin:20px;width:240px;padding:8px 12px;border:1px solid #555;background:#111;color:#fff;font:14px/20px system-ui"></textarea>`,
    );
    const ph = s.items.find((i) => i.label === `"${words}"`);
    expect(ph).toBeDefined();
    expect(ph!.box.w).toBeLessThanOrEqual(240 - 24 - 2);
    expect(ph!.box.h).toBeGreaterThanOrEqual(40);
    expect(ph!.box.y).toBeCloseTo(20 + 1 + 8, 0);
    expect(rules(s)).not.toContain('on-screen');
  });

  it.each([
    [
      'says nothing of text on a picture that sits beside it',
      '<div style="position:absolute;inset:0;background:linear-gradient(to top,rgba(0,0,0,.7),transparent)"></div>',
      false,
    ],
    ['still judges text on a plain card', '', true],
  ])('%s', async (_, picture, judged) => {
    const card = `<div style="position:relative;margin:20px;width:200px;height:120px;background:#e0e3e5">${picture}<span style="position:absolute;left:12px;bottom:12px;color:#fff">Half Day</span></div>`;
    expect(rules(await measure(card)).includes('contrast')).toBe(judged);
  });

  it.each([
    ['lets a badge sit in a corner', 'top:-3px;right:-3px', false],
    ['lets a badge hang off a corner', 'top:-8px;right:-8px', false],
    ['finds a badge laid over the middle', 'top:7px;left:7px', true],
  ])('%s', async (_, at, buried) => {
    const pin = (badge: string) =>
      `<div style="position:relative;margin:40px;width:30px;height:30px"><div style="width:30px;height:30px;border-radius:50%;background:#dc2626"></div><span style="position:absolute;${badge};min-width:16px;height:16px;border-radius:8px;background:#0b2545;color:#fff;font-size:11px;text-align:center">1</span></div>`;
    expect(rules(await measure(pin(at))).includes('buried')).toBe(buried);
  });

  describe('pieces of confetti', () => {
    const pieces = (hidden: string) =>
      `<div ${hidden} style="position:relative;margin:60px;width:120px;height:80px"><span style="position:absolute;left:10px;top:10px;width:12px;height:10px;border-radius:2px;background:#dc2626"></span><span style="position:absolute;left:12px;top:12px;width:12px;height:10px;border-radius:2px;background:#2563eb"></span><span style="position:absolute;left:70px;top:20px;width:40px;height:40px;box-sizing:border-box;border-radius:50%;border:4px solid #fff"></span></div>`;
    const HIDDEN = 'aria-hidden="true"';
    /** `pieces` that let taps through, as a decoration does */
    const untouchable = (hidden: string) =>
      pieces(hidden).replace('style="position:relative', 'style="pointer-events:none;position:relative');
    const boxes = async (html: string) => (await measure(html)).items.filter((i) => i.kind === 'box').length;

    it('may lie over each other when marked as confetti', async () => {
      const found = rules(await measure(untouchable(`${HIDDEN} class="confetti"`)));
      expect(found).not.toEqual(expect.arrayContaining(['buried']));
    });

    it('may lie over each other, and be no size like the rest, as a decoration', async () => {
      const decoration = rules(await measure(untouchable(HIDDEN)));
      expect(decoration).not.toContain('buried');
      expect(decoration).not.toContain('same-size');
    });

    it('is still found buried when hidden from assistive tech but taking taps', async () => {
      // taking taps, it is not a decoration
      expect(rules(await measure(pieces(HIDDEN)))).toContain('buried');
    });

    it('that takes taps is a layout piece, with boxes to size-match', async () => {
      expect(await boxes(pieces(HIDDEN))).toBeGreaterThan(0);
    });

    it('that is a decoration has no box to size-match', async () => {
      expect(await boxes(untouchable(HIDDEN))).toBe(0);
    });
  });

  describe('an icon in a button that can draw a count from ::before', () => {
    const tick = (count: string) =>
      `<style>.t[data-count]::before{content:attr(data-count);order:1}</style><div style="margin:40px"><button class="t" ${count} aria-label="Vote" style="display:flex;align-items:center;justify-content:center;gap:8px;height:34px;min-width:50px;padding:0 10px;border:1px solid #2997ff;border-radius:8px;background:#1d2630;color:#2997ff;font:700 14px system-ui"><svg width="16" height="16" viewBox="0 0 16 16"><path d="M3 8.5l3.2 3.2L13 4.8" stroke="currentColor" stroke-width="2" fill="none"/></svg></button></div>`;
    it('is not judged beside its count', async () => {
      expect(rules(await measure(tick('data-count="3"')))).not.toContain('centred');
    });
    it('is still judged alone', async () => {
      const alone = (await measure(tick(''))).items.find((i) => i.kind === 'control');
      expect(alone?.pseudoWords).toBeUndefined();
      expect(alone?.iconOnly).toBe(true);
    });
  });

  it.each([
    ['does not judge the contrast of words wholly see-through, as in the first frame of a fade-in', 0, false],
    ['judges the contrast of the same words once faded in', 1, true],
  ])('%s', async (_, opacity, judged) => {
    const words = `<div style="margin:40px;padding:12px;background:#2c2c2e"><span style="opacity:${opacity};color:#000">Loading</span></div>`;
    expect(rules(await measure(words)).includes('contrast')).toBe(judged);
  });

  describe('a chip and its tap area', () => {
    const chip = (style: string, off: string) =>
      `<div style="margin:40px"><button ${off} style="${style}height:32px;width:112px;border:0;border-radius:8px;background:#333;color:#fff;font:14px system-ui">+ 5 XP</button></div>`;
    it.each([
      ['is not held to a tap area when locked', 'pointer-events:none;', 'aria-disabled="true"', false],
      ['is not held to a tap area when disabled', 'pointer-events:none;', 'disabled', false],
      ['is held to one when switched off but taking taps', '', 'aria-disabled="true"', true],
      ['is held to one when not switched off', 'pointer-events:none;', '', true],
    ])('%s', async (_, style, off, held) => {
      expect(rules(await measure(chip(style, off))).includes('tap-area')).toBe(held);
    });
  });

  describe('a list card', () => {
    // every row is its contents, whether or not a line divides it off
    const row = (line: string) =>
      `<li style="${line}"><button style="display:block;width:100%;height:80px;padding:0 16px;border:0;background:none;color:#fff;font:16px system-ui;text-align:left"><span style="display:block">Euchre</span><span style="display:block;color:#aaa">4 players</span></button></li>`;
    const card = (below: number) =>
      `<ul style="margin:40px 40px;padding:0 0 ${below}px;list-style:none;border:1px solid #444;border-radius:10px;background:#222">${row('')}${row('border-top:1px solid #444').repeat(3)}</ul>`;
    it.each([
      ['with even rows passes', 0, false],
      ['with room below its rows is padded unevenly', 60, true],
    ])('%s', async (_, below, padded) => {
      expect(rules(await measureLong(card(below))).includes('padded')).toBe(padded);
    });
  });

  describe('a field drawn over its own words', () => {
    const editor = (field: string) =>
      `<div style="position:relative;margin:40px 20px"><div style="position:absolute;inset:0;padding:8px 12px;border:1px solid transparent;border-radius:8px;color:#fff;font:16px/24px system-ui">The youngest player goes first</div><textarea rows="1" style="position:relative;display:block;width:100%;height:42px;box-sizing:border-box;padding:8px 12px;border:1px solid #888;border-radius:8px;resize:none;overflow:hidden;font:16px/24px system-ui;${field}">The youngest player goes first</textarea></div>`;
    const clear = 'background:transparent;color:transparent';
    it.each([
      ['a see-through field does not hide them', editor(clear), false],
      ['an opaque one does', editor('background:#111;color:#fff'), true],
      // Words painted by the fill colour, and words that aren't the field's own, are still hidden.
      ['one that paints them by the fill colour does', editor(`${clear};-webkit-text-fill-color:#fff`), true],
      [
        'one over words that are not its own does',
        editor(clear).replace('>The youngest player goes first</div>', '>Start and timer</div>'),
        true,
      ],
    ])('%s', async (_, html, hidden) => {
      expect(rules(await measure(html)).includes('buried')).toBe(hidden);
    });
  });

  it.each([
    ["lets a button's invisible tap area reach over the line under it", '', false],
    ['finds a painted tap area over the line under it', 'background:#333', true],
  ])('%s', async (_, painted, buried) => {
    const row = (after: string) =>
      `<style>.tap{position:relative;display:block;border:0;background:none;color:#fff;font:14px system-ui;padding:0}.tap::after{content:'';position:absolute;inset:-6px;${after}}</style><div style="margin:40px 20px"><button class="tap">Seven Wonders</button><span style="display:block;color:#aaa;font-size:12px">2–7 players</span></div>`;
    expect(rules(await measure(row(painted))).includes('buried')).toBe(buried);
  });

  it.each([
    ['takes a button laid on a row button, inside its box, as part of the row', 'right:16px;top:12px', false],
    ['finds a button laid half off a row button', 'right:16px;top:40px', true],
  ])('%s', async (_, at, buried) => {
    const row = (pill: string) =>
      `<div style="position:relative;margin:40px 20px;width:358px"><button style="display:flex;width:100%;min-height:56px;align-items:center;padding:0 16px;border:0;background:#222;color:#fff;font:16px system-ui">Setup</button><button style="position:absolute;${pill};height:32px;padding:0 12px;border:1px solid #555;border-radius:16px;background:transparent;color:#fff;font:14px system-ui">Regenerate</button></div>`;
    expect(rules(await measure(row(at))).includes('buried')).toBe(buried);
  });

  it('measures a field widened under the frame that clips it as the frame shows it', async () => {
    const box = (reach: string) =>
      `<div style="display:flex;justify-content:space-between;align-items:center;margin:40px 20px;width:362px"><label for="n" style="font:14px system-ui">2-train routes</label><span style="display:block;width:88px;overflow:hidden;border:1px solid #888;border-radius:8px"><input id="n" placeholder="0" style="box-sizing:border-box;display:block;width:${reach};margin:0 calc((88px - ${reach}) / 2);height:44px;border:0;background:none;color:#fff;text-align:center;font:16px system-ui"></span></div>`;
    const s = await measure(box('202px'));
    const field = s.items.find((i) => i.field && i.kind === 'control');
    expect(field?.box.w).toBeLessThanOrEqual(88);
    expect(rules(s)).not.toContain('overlapping');
    expect(rules(s)).not.toContain('hidden-part');
  });

  it('lets a list that scrolls run under the bar at its foot', async () => {
    const sheet = (bar: string) =>
      `<div style="position:fixed;inset:100px 0 0 0;display:flex;flex-direction:column;background:#111"><div style="flex:1;overflow-y:auto;padding:0 20px">${'<p style="margin:0;height:60px;font:16px system-ui">Good for</p>'.repeat(12)}</div>${bar}</div>`;
    const bar =
      '<div style="position:absolute;left:0;right:0;bottom:0;display:flex;gap:12px;padding:12px 20px;background:#111"><button style="flex:1;height:44px">Clear all</button><button style="flex:1;height:44px">Show 6 games</button></div>';
    expect(rules(await measure(sheet(bar)))).not.toContain('overlapping');
  });

  it('finds words run into a button beside them', async () => {
    const beside =
      '<div style="margin:40px 20px;width:200px;position:relative"><span style="white-space:nowrap;font:16px system-ui">A note far longer than its row</span><button style="position:absolute;right:0;top:-10px;height:44px">Save</button></div>';
    expect(rules(await measure(beside))).toContain('overlapping');
  });

  it('does not expect a left-aligned label in a space-between button to be centred', async () => {
    const s = await measure(
      '<button style="display:flex;justify-content:space-between;width:300px;height:44px;margin:20px;padding:0 12px;border:0;background:#222;color:#fff"><span>Hot potato</span><span>›</span></button>',
    );
    expect(rules(s)).not.toContain('centred');
  });

  it.each([
    ['passes', 0, false],
    ['fails', 4, true],
  ])('%s a label in a centring flex button that sits %ipx off its middle', async (_, dy, off) => {
    const button = `<button style="display:flex;justify-content:center;align-items:center;width:200px;height:44px;margin:20px;padding:0;border:0;background:#222;color:#fff"><span style="position:relative;top:${dy}px">Save</span></button>`;
    expect(rules(await measure(button)).includes('centred')).toBe(off);
  });

  it('names a button that holds only a picture an icon button, not a box', async () => {
    const s = await measure(
      '<button style="margin:20px;width:44px;height:44px"><svg width="20" height="20"><circle cx="10" cy="10" r="8" fill="#fff"/></svg></button>',
    );
    const labels = s.items.map((i) => i.label);
    expect(labels, JSON.stringify(labels)).toContain('an icon button');
    expect(labels).toContain('the icon in an icon button');
  });

  it('names a plain box, an icon and a picture by what they are, never by their styling classes', async () => {
    const s = await measure(
      '<div class="absolute flex" aria-label="Keywords" style="margin:20px;width:200px"><div class="inline-flex" style="width:100px;height:30px;background:#336"></div></div>' +
        '<svg width="20" height="20" style="margin:20px"><circle cx="10" cy="10" r="8" fill="#fff"/></svg><img alt="" width="30" height="30" style="margin:20px" src="data:image/gif;base64,R0lGODlhAQABAAAAACw=">',
    );
    const labels = s.items.map((i) => i.label);
    expect(labels).toContain('a box');
    expect(labels).toContain('an icon');
    expect(labels).toContain('a picture');
    expect(labels.some((l) => /absolute|inline-flex|^the /.test(l))).toBe(false);
  });

  it('leaves out what a bar drawn over it hides', async () => {
    const s = await measure(
      '<div style="height:300px"></div><button style="position:absolute;top:100px;left:20px;width:100px;height:40px">Hidden</button><div style="position:fixed;left:0;right:0;top:80px;height:100px;background:#444"></div>',
    );
    expect(s.items.find((i) => i.label === '"Hidden"')?.buried).toBe(5);
    expect(lint(s).map((f) => f.title)).toContain('"Hidden" is hidden behind something else');
  });

  it('does not report what scrolls under a bar, as a list does under its footer', async () => {
    const s = await measure(
      '<div style="height:200px;overflow-y:auto;position:relative"><div style="height:600px"><button style="position:absolute;top:150px;left:20px;width:100px;height:40px">Under</button></div></div><div style="position:fixed;left:0;right:0;top:120px;height:100px;background:#444"></div>',
    );
    expect(lint(s).map((f) => f.rule)).not.toContain('buried');
  });

  const titles = (s: Awaited<ReturnType<typeof measure>>) => lint(s).map((f) => f.title);

  it('reports what sits under a fixed header at the top of a long page, which scrolling can never uncover', async () => {
    const s = await measureLong(
      '<div style="position:fixed;left:0;right:0;top:0;height:60px;background:#444;z-index:9"></div><h1 style="position:absolute;top:10px;left:20px;margin:0;font-size:20px">Page title</h1><div style="height:3000px"></div>',
    );
    expect(titles(s).join()).toMatch(/"Page title" is (hidden behind|partly covered by)/);
  });

  it('reports a piece inside a scrolling list that an outside box is drawn over, at rest', async () => {
    const s = await measure(
      '<div style="position:relative;height:300px;overflow-y:auto"><div style="height:900px"><button style="position:absolute;top:20px;left:20px;width:100px;height:40px">Under</button></div></div><div style="position:absolute;top:15px;left:0;width:300px;height:60px;background:#444;z-index:9"></div>',
    );
    expect(titles(s)).toContain('"Under" is hidden behind something else');
  });

  it('does not fail a page that scrolls in its html element under a fixed bar it can scroll out from under', async () => {
    const s = await measureLong(
      '<style>html{overflow-y:scroll}</style><div style="height:1500px"><button style="position:absolute;top:620px;left:20px;width:100px;height:40px">Row</button></div><div style="position:fixed;left:0;right:0;bottom:0;height:60px;background:#444"></div>',
    );
    expect(rules(s)).not.toContain('buried');
  });

  it('sees a painted sheet as a cover when its content sits in see-through layout boxes', async () => {
    const s = await measureLong(
      '<button style="position:absolute;top:100px;left:20px;width:100px;height:40px">Behind</button><div style="position:fixed;inset:0 0 auto 0;height:560px;background:#444;z-index:9"><div style="padding:8px"><div style="display:grid"><div></div></div></div></div><div style="height:2000px"></div>',
    );
    expect(titles(s)).toContain('"Behind" is hidden behind something else');
  });

  it('counts a hidden piece in the numbering of its name, so the next one like it keeps its own place', async () => {
    const s = await measureLong(
      '<button style="position:absolute;top:100px;left:20px;width:100px;height:40px" data-x="1">Delete</button><button style="position:absolute;top:300px;left:20px;width:100px;height:40px">Delete</button><div style="position:absolute;top:90px;left:0;width:300px;height:60px;background:#444;z-index:9"></div>',
    );
    const keys = s.items.filter((i) => i.label === '"Delete"').map((i) => i.key);
    expect(new Set(keys).size).toBe(2);
    expect(keys).toContain('button:"Delete"#2');
  });

  it('measures what a zero-size wrapper holds, such as a portal root', async () => {
    const s = await measure(
      '<div id="portal" style="width:0;height:0"><div style="position:fixed;top:100px;left:20px;width:200px;height:50px;background:#336"><span style="position:absolute;top:2px;left:200px">Menu item</span></div></div>',
    );
    expect(s.items.some((i) => i.label === '"Menu item"')).toBe(true);
  });

  it('still flags an icon sat sideways in its button when a screen-reader-only label is beside it', async () => {
    const s = await measure(
      '<button style="display:flex;justify-content:center;align-items:center;width:60px;height:44px;margin:20px;padding:0;border:0;background:#222"><svg width="16" height="16" style="position:relative;left:6px"><circle cx="8" cy="8" r="6" fill="#fff"/></svg><span style="position:absolute;width:1px;height:1px;overflow:hidden;clip-path:inset(50%)">Close</span></button>',
    );
    expect(rules(s)).toContain('centred');
  });

  it('marks what is fixed to an edge, and what sits in a fixed bar', async () => {
    const s = await measureLong(
      '<div style="height:300px"></div><div style="position:fixed;left:0;right:0;bottom:0;height:60px"><button style="margin:8px">Show</button></div><div style="position:fixed;top:0;left:0;height:40px"><button>Top</button></div><button style="margin:20px">Free</button>',
    );
    const pin = (l: string) => s.items.find((i) => i.label === l)?.pinned;
    expect(pin('"Show"')).toBe('bottom');
    expect(pin('"Top"')).toBe('top');
    expect(pin('"Free"')).toBeUndefined();
  });

  it('reports a fixed piece a bar hides even inside a scrolling box, which does not scroll it', async () => {
    const s = await measure(
      '<div style="height:200px;overflow-y:auto"><div style="height:600px"><button style="position:fixed;top:100px;left:20px;width:100px;height:40px">Pinned</button></div></div><div style="position:fixed;left:0;right:0;top:90px;height:70px;background:#444"></div>',
    );
    expect(lint(s).map((f) => f.title)).toContain('"Pinned" is hidden behind something else');
  });

  it('does not report what a page scrolls under its fixed tab bar', async () => {
    const s = await measureLong(
      '<div style="height:3000px"><button style="position:absolute;top:560px;left:20px;width:100px;height:30px">Row near foot</button></div><nav style="position:fixed;left:0;right:0;bottom:0;height:80px;background:#444">Tabs</nav>',
    );
    expect(lint(s).map((f) => f.rule)).not.toContain('buried');
  });

  it('reports a piece the page draws a card over, though the window scrolls', async () => {
    const s = await measureLong(
      '<div style="height:3000px"><button style="position:absolute;top:100px;left:20px;width:100px;height:30px">Under card</button><div style="position:absolute;top:90px;left:0;width:300px;height:60px;background:#444;z-index:5"></div></div>',
    );
    expect(lint(s).map((f) => f.title)).toContain('"Under card" is hidden behind something else');
  });

  it('is not buried by a transparent layer that paints nothing', async () => {
    const s = await measure(
      '<div style="height:300px"></div><button style="position:absolute;top:100px;left:20px;width:100px;height:30px">Clear</button><div style="position:fixed;inset:0;z-index:50"></div>',
    );
    expect(lint(s).map((f) => f.rule)).not.toContain('buried');
  });

  it('leaves out a screen-reader-only label, which is kept off the picture on purpose', async () => {
    const s = await measure(
      '<div style="height:300px"><button style="width:120px;height:40px">Time<span style="position:absolute;width:1px;height:1px;overflow:hidden;clip-path:inset(50%)">Any</span></button></div>',
    );
    expect(s.items.find((i) => i.label === '"Any"')).toBeUndefined();
  });

  it('leaves out what a closed details holds, and keeps its summary', async () => {
    const s = await measure(
      '<details style="margin:20px"><summary>Open me</summary><p>Hidden row text</p></details><p style="margin:0 20px">after</p>',
    );
    expect(s.items.find((i) => i.label === '"Hidden row text"')).toBeUndefined();
    expect(s.items.find((i) => i.label === '"Open me"')).toBeDefined();
    expect(s.items.find((i) => i.label === '"after"')).toBeDefined();
  });

  it('measures what an open details holds', async () => {
    const o = await measure('<details open style="margin:20px"><summary>Open me</summary><p>Shown text</p></details>');
    expect(o.items.find((i) => i.label === '"Shown text"')).toBeDefined();
  });

  it('reports a hidden piece once, not once for each part inside it', async () => {
    const s = await measure(
      '<div style="height:300px"></div><button style="position:absolute;top:100px;left:20px;width:140px;height:40px"><span>One</span> <span>Two</span><svg width="12" height="12"><circle cx="6" cy="6" r="5" fill="#fff"/></svg></button><div style="position:fixed;left:0;right:0;top:90px;height:70px;background:#444;z-index:9"></div>',
    );
    expect(lint(s).filter((f) => f.rule === 'buried')).toHaveLength(1);
  });

  it('does not mark a sticky heading pinned until it has stuck', async () => {
    const s = await measureLong(
      '<div style="height:500px"></div><h2 style="position:sticky;top:0;margin:0">Section</h2><div style="height:900px"></div>',
    );
    expect(s.items.find((i) => i.label === '"Section"')?.pinned).toBeUndefined();
  });

  it('reads an icon colour from the shape it is painted on, as sprite icon sets paint it', async () => {
    const icon = (fill: string) =>
      `<button aria-label="Go" style="margin:20px;width:60px;height:44px;border:0;background:#222"><svg width="18" height="18" viewBox="0 0 24 24"><path fill="${fill}" d="M5 12h14v2H5z"/></svg></button>`;
    const a = await measure(icon('#fff'));
    const b = await measure(icon('#e33'));
    expect(
      matchesMock(a, b, true)
        .map((f) => f.title)
        .join(),
    ).toMatch(/colour of the icon/);
  });

  it('reports a piece a bar covers only in part', async () => {
    const s = await measure(
      '<div style="height:300px"></div><button style="position:absolute;top:100px;left:20px;width:100px;height:80px">Half</button><div style="position:fixed;left:0;right:0;top:100px;height:30px;background:#444"></div>',
    );
    expect(lint(s).map((f) => f.title)).toContain('"Half" is partly covered by something else');
  });
});

describe.skipIf(!hasBrowser)('measure: what a person cannot read', () => {
  const one = async (body: string, label: string) => (await measure(body)).items.find((i) => i.label === `"${label}"`);

  it.each([
    ['marks text an ellipsis cuts short', 60, true],
    ['does not mark text that fits', 300, undefined],
  ])('%s', async (_, w, clipped) => {
    const box = `<div style="margin:20px;width:${w}px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">A long label for this box</div>`;
    const label = await one(box, 'A long label for this box');
    expect(label).toBeDefined();
    expect(label?.clipped).toBe(clipped);
  });

  it.each([
    ['marks', 'hidden', true],
    ['does not mark', 'auto', undefined],
    ['does not mark', 'visible', undefined],
  ])('%s a piece partly outside a box whose overflow is %s', async (_, overflow, cut) => {
    const wrap = (o: string) =>
      `<div style="margin:20px;width:120px;height:40px;overflow:${o}"><button style="margin-left:50px;width:100px;height:30px">Half</button></div>`;
    const half = await one(wrap(overflow), 'Half');
    expect(half).toBeDefined();
    expect(half?.cut).toBe(cut);
  });

  describe('the contrast of text over the colour behind it, through a see-through layer', () => {
    const contrast = async (fg: string, bg: string) => (await one(t(fg, bg), 'Reads'))?.contrast;
    const t = (fg: string, bg: string) =>
      `<div style="background:${bg}"><div style="background:rgba(0,0,0,0)"><p style="margin:20px;color:${fg}">Reads</p></div></div>`;
    it('is 21 for white on black', async () => expect(await contrast('#fff', '#000')).toBe(21));
    it('is low for grey on grey', async () => expect(await contrast('#777', '#888')).toBeLessThan(1.5));
    it('counts half-opaque text over white as faded', async () =>
      expect(await contrast('rgba(0,0,0,0.5)', '#fff')).toBeCloseTo(3.95, 1));
  });

  it('says nothing of contrast over a picture or gradient', async () => {
    const s = await one(
      '<div style="background:linear-gradient(#000,#fff)"><p style="margin:20px;color:#888">Reads</p></div>',
      'Reads',
    );
    expect(s?.contrast).toBeUndefined();
  });
});

describe.skipIf(!hasBrowser)('measure: colours and axes', () => {
  const one = async (body: string, label: string) => (await measure(body)).items.find((i) => i.label === `"${label}"`);

  it('reads a colour the browser answers as oklab() as rgba', async () => {
    const s = await one(
      '<p style="margin:20px;color:oklab(0.7 0.1 0.1 / 0.5);background:oklab(0.3 0 0)">Tint</p>',
      'Tint',
    );
    expect(s?.style?.color).toMatch(/^rgba\(\d+, \d+, \d+, 0\.5\d?\)$/);
    expect(s?.style?.bg).toMatch(/^rgba\(\d+, \d+, \d+, 1\)$/);
    expect(s?.contrast).toBeGreaterThan(1);
  });

  describe('the contrast of a line', () => {
    const contrast = async (o: number) =>
      (await one(`<p style="margin:20px;color:#fff;opacity:${o}">Fade</p>`, 'Fade'))?.contrast;
    it('is whole when solid', async () => {
      expect(await contrast(1)).toBe(21);
    });
    it('is lower when faded', async () => {
      expect(await contrast(0.3)).toBeLessThan(5);
    });
  });

  it.each([
    ['flex-start', false],
    ['center', true],
  ])('judges a label in a column flex across by align-items: %s, not justify-content', async (align, centred) => {
    const button = `<button style="display:flex;flex-direction:column;align-items:${align};justify-content:center;width:300px;height:60px;margin:20px;padding:0 12px;border:0;background:#222;color:#fff"><span>Left label</span></button>`;
    const label = (await measure(button)).items.find((i) => i.kind === 'text' && i.label === '"Left label"');
    expect(label?.centres?.x).toBe(centred);
  });
});

describe.skipIf(!hasBrowser)('measure: an underline', () => {
  it.each([
    ['is no reason to call words too low', 'text-decoration:underline dotted;text-underline-offset:4px', false],
    ['still leaves words without one judged', '', false],
    ['still leaves words without one found when low', 'position:relative;top:3px', true],
  ])('%s', async (_, style, found) => {
    const m = await measure(
      `<button style="display:flex;align-items:center;width:160px;height:44px;margin:20px;padding:0;border:0;background:#222;color:#fff;font:14px/20px sans-serif"><span style="${style}">Unused food</span></button>`,
    );
    expect(lint(m).some((f) => f.title.includes('too low'))).toBe(found);
  });
});

describe.skipIf(!hasBrowser)('measure: icon over words', () => {
  it('marks a control with an icon and its own words, and not one with only words', async () => {
    const s = await measure(
      '<button style="margin:20px;width:160px;height:50px;display:flex;flex-direction:column;align-items:center;justify-content:center"><svg width="16" height="16"><circle cx="8" cy="8" r="6" fill="#fff"/></svg>With icon</button><button style="margin:20px;width:160px;height:50px">Words only</button>',
    );
    const of = (l: string) => s.items.find((i) => i.kind === 'control' && i.label === `"${l}"`);
    expect(of('With icon')?.mixed).toBe(true);
    expect(of('Words only')?.mixed).toBeUndefined();
  });

  it("measures the capitals of a control's own words beside its icon, where the icon's middle should be", async () => {
    // padding that is not even and a descender move the row's middle, not the capitals'
    const s = await measure(
      '<button style="margin:20px;display:flex;align-items:center;gap:8px;height:32px;padding:0 12px 1px;font:14px sans-serif"><svg width="16" height="16" viewBox="0 0 24 24"><path d="M12 3l7 7-7 7-7-7z" fill="#fff"/></svg>Regenerate</button><button style="margin:20px;height:32px">Words only</button>',
    );
    const of = (l: string) => s.items.find((i) => i.kind === 'control' && i.label === `"${l}"`);
    const words = of('Regenerate')?.words;
    const box = of('Regenerate')!.box;
    expect(words).toBeDefined();
    // the capitals of 14px words stand 9 to 11px tall, inside the button, right of the 16px icon
    expect(words!.h).toBeGreaterThan(8);
    expect(words!.h).toBeLessThan(12);
    expect(words!.x).toBeGreaterThan(box.x + 12 + 16);
    expect(words!.y).toBeGreaterThan(box.y);
    expect(words!.y + words!.h).toBeLessThan(box.y + box.h);
    expect(of('Words only')?.words).toBeUndefined();
  });

  it.each([
    ['names a diamond drawn 2 units high in its box', 'M12 3l7 7-7 7-7-7z', 1],
    ['leaves alone one drawn on its middle', 'M12 5l7 7-7 7-7-7z', 0],
  ])('%s, beside words', async (_, d, found) => {
    const m = await measure(
      `<button style="margin:20px;display:flex;align-items:center;gap:8px;height:32px;padding:0 12px 1px;font:14px sans-serif;background:#222;color:#fff;border:0"><svg width="16" height="16" viewBox="0 0 24 24"><path d="${d}" fill="#fff"/></svg>Regenerate</button>`,
    );
    expect(lint(m).filter((f) => f.title.includes('words beside it'))).toHaveLength(found);
  });

  describe('what a drawn copy gets wrong', () => {
    const row = (o: { spacing?: string; colour?: string; path?: string }) =>
      `<button aria-label="Go" style="display:flex;gap:8px;align-items:center;margin:20px;width:160px;height:44px;border:0;background:#222;color:#fff"><svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="${o.colour ?? '#fff'}" stroke-width="2"><path d="${o.path ?? 'M5 12h14'}"/></svg><span style="letter-spacing:${o.spacing ?? '0'}">Open</span></button>`;
    let mock: Awaited<ReturnType<typeof measure>>;
    beforeAll(async () => {
      mock = await measure(row({}));
    });
    const differences = async (build: Parameters<typeof row>[0]) =>
      matchesMock(mock, await measure(row(build)), true).map((f) => f.title);
    it('says nothing when the copy is the same', async () => {
      expect(await differences({})).toEqual([]);
    });
    it('catches letters spaced differently', async () => {
      expect((await differences({ spacing: '2px' })).join()).toMatch(/further apart/);
    });
    it('catches an icon in another colour', async () => {
      expect((await differences({ colour: '#e33' })).join()).toMatch(/colour of the icon/);
    });
    it('catches a different icon drawn in its place', async () => {
      expect((await differences({ path: 'M12 5v14' })).join()).toMatch(/drawn differently/);
    });
  });

  it('keeps full labels, never cutting one with an ellipsis', async () => {
    const label = '60 min: show games up to 60 minutes, for a long evening';
    const s = await measure(
      `<button style="margin:20px;min-height:44px;width:200px;line-height:20px">${label}</button>`,
    );
    const names = s.items.map((i) => i.label);
    expect(names).toContain(`"${label}"`);
    expect(names.join('')).not.toContain('…');
  });

  it('records the colours behind faded words, and how faded they are', async () => {
    const faded = await measure(
      '<div style="margin:20px;background:#fff"><span style="opacity:.5;color:#222">Quiet words</span></div>',
    );
    const it = faded.items.find((i) => i.contrastData);
    expect(it?.contrastData).toEqual({ fg: '#222222', bg: '#ffffff', fade: 0.5 });
  });

  it('puts the colours in the finding of words too pale to read', async () => {
    const full = await measure(
      '<div style="margin:20px;background:#fff"><span style="color:#aaa">Pale words</span></div>',
    );
    expect(full.items.find((i) => i.contrastData)?.contrastData?.fade).toBe(1);
    const found = lint(full).find((f) => f.rule === 'contrast');
    expect(found?.contrast).toMatchObject({
      fg: '#aaaaaa',
      bg: '#ffffff',
      need: 4.5,
      sample: 'Pale words',
    });
  });

  it('reports the names the page carries and the regions of the feature', async () => {
    const s = await measure(
      '<div data-lint-name="a very long name for a group that is over thirty" style="margin:20px"><button data-lint-feature="Filters" style="width:120px;height:44px">Go</button></div>',
    );
    expect(s.names).toContain('a very long name for a group that is over thirty');
    expect(s.features).toHaveLength(1);
    expect(s.features?.[0].name).toBe('Filters');
    expect(s.features?.[0].box.w).toBe(120);
    expect(lint(s).some((f) => f.rule === 'long-name')).toBe(true);
  });
});

describe.skipIf(!hasBrowser)("measure: components named by the page's own HTML", () => {
  const btn = '<button style="display:block;margin:10px 20px;width:120px;height:44px">Go</button>';
  const comp = (s: Awaited<ReturnType<typeof measure>>) => lint(s).filter((f) => f.rule === 'components');
  it('names a dialog by its aria-label', async () => {
    const s = await measure(`<div role="dialog" aria-label="Keywords menu">${btn}</div>`);
    expect(s.items.map((i) => i.component?.join('/'))).toContain('Keywords menu');
    expect(comp(s)).toEqual([]);
  });
  it('names a group by its legend', async () => {
    const s = await measure(`<fieldset style="border:0"><legend>Players</legend>${btn}</fieldset>`);
    expect(s.items.map((i) => i.component?.join('/'))).toContain('Players');
    expect(comp(s)).toEqual([]);
  });
  it('names a menu by its first heading, and a table by its caption', async () => {
    const s = await measure(
      `<div role="menu"><h2>Sort</h2>${btn}</div><table><caption>Collection</caption><tr><td>${btn}</td></tr></table>`,
    );
    const paths = s.items.map((i) => i.component?.join('/')).filter(Boolean);
    expect(paths).toContain('Sort');
    expect(paths).toContain('Collection');
  });
  it('fails a dialog with no name, and says to give it an aria-label', async () => {
    const found = comp(await measure(`<div role="dialog">${btn}</div>`));
    expect(found.some((f) => f.severity === 'fix' && /no name/.test(f.title))).toBe(true);
    expect(found.map((f) => f.measured).join()).toContain('aria-label');
  });
  it('fails a screen where no component is named at all', async () => {
    const found = comp(await measure(`<div>${btn}</div>`));
    expect(found.map((f) => f.title)).toContain('No component is named on this screen');
  });
  it('does not judge an unnamed table outside the components the page marks', async () => {
    const s = await measure(`<div data-lint-top="Bar">${btn}</div><table><tr><td>${btn}</td></tr></table>`);
    expect(comp(s)).toEqual([]);
  });
  it('fails each unnamed component once, however many pieces it holds', async () => {
    const tbl = `<table><tr><td>${btn}</td><td>${btn}</td></tr></table>`;
    const found = comp(await measure(`${tbl}${tbl}`)).filter((f) => /no name/.test(f.title));
    expect(found).toHaveLength(2);
  });
  it('lets a marked component stand in for a semantic one', async () => {
    expect(comp(await measure(`<div data-lint-top="Panel">${btn}</div>`))).toEqual([]);
  });
});

describe.skipIf(!hasBrowser)('measure: content scrolling inside a fixed sheet', () => {
  const sheet = (hole: string) =>
    `<div style="position:fixed;left:0;right:0;top:0;height:300px;display:flex;flex-direction:column;background:#222"><div style="flex:1;overflow-y:auto"><div style="height:250px"></div><button style="display:block;margin:0 20px;width:120px;height:50px">Last chip</button><div style="height:200px"></div></div>${hole}</div>`;
  it("does not call a chip under the sheet's foot bar hidden, since the list scrolls out from under it", async () => {
    const s = await measure(sheet('<div style="height:60px;background:#06c;margin-top:0">Foot</div>'));
    expect(lint(s).map((f) => f.rule)).not.toContain('buried');
  });
  it('still reports a chip a fixed overlay covers on a page that does not scroll', async () => {
    const s = await measure(
      '<button style="position:fixed;left:20px;top:20px;width:120px;height:50px">Hidden chip</button><div style="position:fixed;left:0;top:0;width:300px;height:120px;background:#06c;z-index:5"></div>',
    );
    expect(lint(s).map((f) => f.rule)).toContain('buried');
  });
});

describe.skipIf(!hasBrowser)('measure: a switch track is not judged for padding', () => {
  const sw = (on: boolean, role: string) =>
    `<button ${role} style="display:block;margin:20px;border:0;background:none;padding:0"><span style="display:block;width:36px;height:20px;border-radius:10px;background:#444;position:relative"><span style="position:absolute;top:3px;${on ? 'right' : 'left'}:3px;width:14px;height:14px;border-radius:7px;background:#fff"></span></span></button>`;
  it.each([false, true])('does not fail the track with the knob at either end, on: %s', async (on) => {
    const s = await measure(sw(on, 'role="switch" aria-checked="' + on + '"'));
    expect(lint(s).filter((f) => f.rule === 'padded')).toEqual([]);
  });
  it.each([
    ['still fails a painted pill whose text hugs one side when it is no switch', '', true],
    ['passes the same pill as a switch', 'role="switch" aria-checked="false"', false],
  ])('%s', async (_, role, fails) => {
    const pill = `<div ${role} style="margin:20px;width:140px;height:30px;border-radius:15px;background:#444"><div><span style="margin-left:2px">Go</span></div></div>`;
    expect(rules(await measure(pill)).includes('padded')).toBe(fails);
  });
});

describe.skipIf(!hasBrowser)('measure: pieces that wrap, nest and scroll', () => {
  const btn = (words: string, style = '') =>
    `<button style="display:block;width:330px;margin:0 0 8px 20px;font:13px/20px 'Liberation Sans',sans-serif;padding:6px 14px;min-height:36px;${style}">${words}</button>`;
  const chips = (extra: string) =>
    `<div style="padding-top:20px">${btn('One')}${btn('Two')}${btn('Three')}${extra}</div>`;
  const long = btn(
    'A long description that is certain<br>to run over two lines of a narrow button, as a real one does',
  );

  it('does not hold a button whose words wrap onto two lines to its one-line neighbours height', async () => {
    const s = await measure(chips(long));
    const wrapped = s.items.find((i) => i.label.startsWith('"A long description'));
    expect(wrapped?.lines).toBe(2);
    expect(s.items.find((i) => i.label === '"One"')?.lines).toBeUndefined();
    expect(wrapped!.box.h).toBeGreaterThan(40);
    expect(rules(s)).not.toContain('same-size');
  });

  it('still reports a one-line button that is taller than its one-line neighbours', async () => {
    expect(rules(await measure(chips(btn('Tall', 'height:52px'))))).toContain('same-size');
  });

  it.each([
    ['even round them', '13.5px 18px 18px', false],
    ['with none below them', '13.5px 18px 0', true],
  ])('counts a painted row and a picture inside a card as its contents, padded %s', async (_, padding, tight) => {
    const picture =
      "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='364' height='60'%3E%3Crect width='364' height='60' fill='%23888'/%3E%3C/svg%3E";
    // the title's capitals start 4.5px under its line box, so 13.5px above it is 18px to the eye
    const card = (pad: string) =>
      `<div style="margin:20px;width:400px;box-sizing:border-box;padding:${pad};background:#333;border-radius:14px"><div style="font:14px/20px system-ui">Title of the card</div><div style="margin-top:12px;background:#555;border-radius:8px"><img alt="a picture" width="364" height="60" style="display:block" src="${picture}"></div><div style="margin-top:12px;padding:10px 12px;background:#444;border-radius:10px;display:flex;justify-content:space-between;align-items:center"><span style="font:13px/19px system-ui">A row inside the card</span><button style="font:13px/19px system-ui">Go</button></div></div>`;
    const { screen } = await read(`file://${page(card(padding))}`, { width: 600, height: 240, fits: true });
    if (tight)
      expect(lint(screen).map((f) => f.title)).toContain(
        '"Title of the cardA row inside the cardGo" has no room on its bottom side',
      );
    else expect(rules(screen)).not.toContain('padded');
  });

  describe('a slice of a page scrolled far down', () => {
    const card = (pad: string) =>
      `<div style="height:1500px"></div><div style="margin:20px;width:300px;padding:${pad};background:#333;border-radius:14px"><div style="font:14px/20px system-ui">Title of the card</div><div style="font:13px/19px system-ui;margin-top:8px">Second line of the card</div></div><div style="height:1500px"></div>`;
    const slice = async (pad: string) =>
      await read(`file://${page(card(pad))}`, { steps: [{ slice: 1400 }], height: 300 });
    it('is judged for padding as at the top', async () => {
      // 13.5px above the title looks 18px (capitals start 4.5px under the line box); 13.5px under is 18px below the
      // baseline
      const even = await slice('13.5px 18px 13.5px');
      expect(even.scrollY).toBe(1400);
      const title = even.screen.items.find((i) => i.label === '"Title of the card"');
      // the rows of its words are on the same page as the box that holds them
      expect(title?.caps?.top).toBeGreaterThan(100);
      expect(title?.caps?.top).toBeLessThan(160);
      expect(rules(even.screen)).not.toContain('padded');
    });
    it('fails a card with no room above its title', async () => {
      const tight = await slice('1px 18px 13.5px');
      expect(lint(tight.screen).map((f) => f.rule)).toContain('padded');
    });
  });
  it('measures a page scrolled as far as it goes at the scroll the picture is taken at, though a box is shorter for a moment', async () => {
    // the last box has its own height: the fit check briefly shortens the page, pulling an end-scrolled page up
    const f = page(
      `<div style="height:1800px"></div><button id="m" style="display:block;margin:0 20px;width:200px;height:44px">Mark</button><div style="margin:20px;height:400px;background:#333;border-radius:14px"><div style="padding:10px">Few words</div></div>`,
    );
    const { screen, scrollY } = await read(`file://${f}`, { steps: [{ slice: 99999 }], height: 700 });
    const mark = screen.items.find((i) => i.label === '"Mark"');
    expect(scrollY).toBeGreaterThan(1000);
    // the button is 1800px down the page: on the picture it is that far, less the scroll
    expect(mark?.box.y).toBeCloseTo(1800 - (scrollY ?? 0), 0);
  });
});
