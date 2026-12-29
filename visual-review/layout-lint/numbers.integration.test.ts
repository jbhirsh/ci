// A real page per design number, with a piece to flag and one to leave, in WebKit (ci#317 step 8).
// Pages here settle disputed findings and misses. Skipped without WebKit.
import { existsSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { webkit } from 'playwright';
import { describe, expect, it } from 'vitest';
import { MEASURE } from './measure.ts';
import { numberFindings } from './numbers.ts';
import { lint } from './rules.ts';
import { sharedCapture } from './test-capture.ts';

const read = sharedCapture();
const hasBrowser = (() => {
  try {
    return existsSync(webkit.executablePath());
  } catch {
    return false;
  }
})();

const found = async (body: string, rule: string, width = 402, rules = numberFindings) => {
  const f = path.join(mkdtempSync(path.join(tmpdir(), 'nm-')), 'index.html');
  writeFileSync(
    f,
    `<!doctype html><meta charset="utf-8"><body style="margin:0;font:14px/20px system-ui;background:#000;color:#fff">${body}`,
  );
  // the whole lint reads the drawn pixels too
  const { screen } = await read(`file://${f}`, { width, height: 260, fits: true, ink: rules === lint });
  return rules(screen)
    .filter((x) => x.rule === rule)
    .map((x) => ({ item: screen.items.find((i) => i.id === x.item)?.label, severity: x.severity }));
};

describe.skipIf(!hasBrowser)('the design numbers on real pages', () => {
  it.each([
    ['a faint field border fails', '#222', 1],
    ['a clear one passes', '#888', 0],
  ])('edge contrast: %s', async (_, border, n) => {
    const field = `<input aria-label="Name" style="display:block;margin:16px;width:300px;height:44px;box-sizing:border-box;background:#000;color:#fff;border:1px solid ${border}">`;
    expect(await found(field, 'edge-contrast')).toHaveLength(n);
  });

  it.each([
    ['a faint switch fails', '#1c1c1c', 1],
    ['a filled one passes', '#8a8a8a', 0],
  ])('edge contrast: %s', async (_, bg, n) => {
    const sw = `<button role="switch" aria-checked="false" aria-label="Sound" style="display:block;margin:16px;width:52px;height:32px;border:0;border-radius:16px;background:${bg}"></button>`;
    expect(await found(sw, 'edge-contrast')).toHaveLength(n);
  });

  it.each([
    ['a rule above a row of words is a divider, not an outline, so it is not judged', 'border-top', 0],
    ['a line all round the same row is an outline', 'border', 1],
  ])('edge contrast: %s', async (_, border, n) => {
    const row = `<label style="display:flex;gap:8px;margin:16px;width:300px;padding-top:12px;${border}:1px solid #222;color:#fff"><input type="checkbox" aria-label="Bonus"><span>Longest route</span></label>`;
    expect(await found(row, 'edge-contrast')).toHaveLength(n);
  });

  it.each([
    [
      'field over a picture',
      `<div style="background:linear-gradient(#000,#111);padding:16px"><input aria-label="Name" style="width:300px;height:44px;background:#000;border:1px solid #222"></div>`,
    ],
    [
      'disabled field',
      `<input disabled aria-label="Name" style="display:block;margin:16px;width:300px;height:44px;background:#000;border:1px solid #222">`,
    ],
  ])('edge contrast: a %s is not judged', async (_, field) => {
    expect(await found(field, 'edge-contrast')).toEqual([]);
  });

  // a monospace font and a width in ch: the line holds exactly as many characters as the width says
  const col = (ch: number) =>
    `<p style="margin:0 16px;width:${ch}ch;font-family:monospace">${'word '.repeat(60).trim()}</p>`;
  const sev = async (ch: number) => (await found(col(ch), 'line-length', 900)).map((x) => x.severity);

  it.each([
    [85, 'fail', 'fix'],
    [70, 'warn', 'warning'],
  ])('line length: %d characters less one on a line %s', async (ch, _, severity) => {
    expect(await sev(ch)).toEqual([severity]);
  });

  it('line length: 59 characters on a line pass', async () => {
    expect(await sev(60)).toEqual([]);
  });

  describe('early wrap', () => {
    const line = (css: string, left = 'auto') =>
      `<div style="display:flex;gap:8px;margin:16px;width:700px"><p style="margin:0;${css}">${'word '.repeat(30).trim()}</p><button style="flex:none;margin-left:${left};width:60px;height:44px">p. 4</button></div>`;
    const spaced = (inside: string, row = '') =>
      `<div style="width:700px"><div style="display:flex;gap:8px;${row}">${inside}<a href="#p4" style="flex:none;width:60px;height:44px">p. 4</a></div></div>`;
    const words = 'word '.repeat(30).trim();

    const link = (html: string) => html.replace('<button', '<a href="#p4"').replace('</button>', '</a>');

    it.each([
      ['with the chip beside them', line('max-width:300px'), 1],
      // the same cap with a citation link pulled in beside the words: the row is left empty on its right
      ['with a citation pulled in beside them', link(line('max-width:300px', '0')), 1],
      // a button that is no citation may stay beside capped words, as the line length holds them
      ['not beside a button that is no citation', line('max-width:300px', '0'), 0],
      ['not where they fill the row', line('flex:1'), 0],
    ])('words capped short of the row edge fail %s', async (_, html, findings) => {
      expect(await found(html, 'early-wrap', 900)).toHaveLength(findings);
    });

    it('a cap on a box round the words fails too', async () => {
      // the cap on a box round the words, with the chip after that box
      const nested = `<div style="display:flex;margin:16px;width:700px"><span style="display:flex;max-width:300px"><i style="width:20px;flex:none"></i><div style="flex:1">${'word '.repeat(30).trim()}</div></span><a href="#p4" style="flex:none;width:60px;height:44px">p. 4</a></div>`;
      expect(await found(nested, 'early-wrap', 900)).toHaveLength(1);
    });

    it('a bold phrase that wraps is part of the words that fill the row', async () => {
      // a bold phrase that wraps, or ends the longest line, is part of the words that fill the row
      const bold = `<div style="display:flex;gap:8px;margin:16px;width:300px"><p style="margin:0;flex:1;font:16px monospace">aaaaaaaa <b>bbbb cccccccccccc</b> dd eeeeeeeeeeeeeeeeeeeeeee</p><button style="flex:none;width:60px;height:44px">p. 4</button></div>`;
      expect(await found(bold, 'early-wrap', 900)).toEqual([]);
    });

    // words in a span are judged too, as is a cap on the whole row or through a display:contents box
    it.each([
      ['span', spaced(`<div style="max-width:300px"><span>${words}</span></div>`)],
      ['row', spaced(`<p style="flex:1">${words}</p>`, 'max-width:360px')],
      ['box', spaced(`<div style="display:contents"><p style="max-width:300px">${words}</p></div>`)],
    ])('a capped %s fails', async (_, html) => {
      expect(await found(html, 'early-wrap', 900)).toHaveLength(1);
    });

    it.each([
      [
        'a capped row with a column beside it has no room to grow into',
        `<div style="display:flex;gap:8px;width:668px"><div style="display:flex;gap:8px;max-width:360px"><p style="margin:0;flex:1">${words}</p><a href="#p4" style="flex:none;width:60px;height:44px">p. 4</a></div><aside style="width:300px;height:80px">Side</aside></div>`,
      ],
      [
        'the margin round a centred row is no room to grow into',
        `<div style="width:900px"><div style="display:flex;gap:8px;max-width:400px;margin:0 auto"><p style="margin:0;flex:1">${words}</p><a href="#p4" style="flex:none;width:60px;height:44px">p. 4</a></div></div>`,
      ],
    ])('%s', async (_, html) => {
      expect(await found(html, 'early-wrap', 900)).toEqual([]);
    });

    it('two tiles side by side pass, as they are not words and their citation', async () => {
      const tile = (t: string) => `<div style="width:150px"><p>${t}</p></div>`;
      expect(
        await found(
          `<div style="display:flex;gap:8px;margin:16px">${tile('Longest continuous route bonus')}${tile('Most completed tickets bonus')}</div>`,
          'early-wrap',
        ),
      ).toEqual([]);
    });

    it('words that fill the row and wrap before a long word pass', async () => {
      // they leave a ragged edge, not spare room
      expect(
        await found(spaced(`<p style="flex:1">short words then ${'W'.repeat(40)}</p>`), 'early-wrap', 900),
      ).toEqual([]);
    });

    // words that run up to a chip on the right are not held to the line length
    const long = line('flex:1').replace('word '.repeat(30).trim(), 'word '.repeat(60).trim()).replace('700px', '860px');
    const cited = long.replace('<button', '<a href="#p4"').replace('</button>', '</a>');

    it.each([
      ['words up to a chip on the right pass the line length', cited, 0],
      ['the same words up to a button are held to it', long, 1],
    ])('%s', async (_, html, flagged) => {
      expect(await found(html, 'line-length', 900)).toHaveLength(flagged);
    });

    it('words that fit on one line beside their citation pass', async () => {
      const oneLine = cited.replace('word '.repeat(60).trim(), 'word '.repeat(17).trim());
      expect(await found(oneLine, 'line-length', 900)).toEqual([]);
    });

    it('a side column of the page is not a piece that goes with the words', async () => {
      const page = `<div style="display:grid;grid-template-columns:1fr 300px;width:860px"><p style="max-width:300px">${'word '.repeat(30).trim()}</p><aside style="height:80px">Side</aside></div>`;
      expect(await found(page, 'early-wrap', 900)).toEqual([]);
    });
  });

  it('line length: short text is not judged, however wide', async () => {
    expect(await found('<p style="margin:16px">A short sentence of ordinary length.</p>', 'line-length', 900)).toEqual(
      [],
    );
  });

  it('line length: a heading is not judged, however wide', async () => {
    const h = `<h2 style="margin:16px;font-size:14px">${'word '.repeat(30).trim()}</h2>`;
    expect(await found(h, 'line-length', 1100)).toEqual([]);
  });

  it.each([
    ['a 14px text field fails', '<input aria-label="Name" style="font-size:14px">', 1],
    ['a 14px text area fails', '<textarea aria-label="Note" style="font-size:14px"></textarea>', 1],
    ['a 14px select fails', '<select aria-label="Kind" style="font-size:14px"><option>One</option></select>', 1],
    ['a field that inherits 14px fails', '<input type="search" aria-label="Find" style="font:inherit">', 1],
    ['a 16px field passes', '<input aria-label="Name" style="font-size:16px">', 0],
    ['a 14px date field fails', '<input type="date" aria-label="Day" style="font-size:14px">', 1],
    ['a 14px checkbox passes', '<input type="checkbox" aria-label="On" style="font-size:14px">', 0],
  ])('field size: %s', async (_, field, flagged) => {
    expect(await found(`<div style="margin:16px">${field}</div>`, 'field-size')).toHaveLength(flagged);
  });

  // a drop-down as apps draw one: its button, and a layer out of the flow with a shadow
  const drop = (inside: string, width: number, button = 120) =>
    `<div style="position:relative;margin:16px"><button aria-expanded="true" style="width:${button}px">Pick</button>` +
    `<div style="position:absolute;z-index:5;left:0;top:40px;width:${width}px;box-shadow:0 4px 12px #000">${inside}</div></div>`;
  const choices =
    '<button style="display:block;width:180px">One</button><button style="display:block;width:180px">Two</button>';
  const boxes =
    '<button style="width:180px">Add</button><input aria-label="Name" placeholder="Team A" style="display:block;width:100%">';
  it.each([
    ['a drop-down wider than its choices fails', drop(choices, 300), 1],
    [
      'one on a page with named parts fails',
      // the page judges only its named parts, and the box itself names none: its named choices carry it
      drop(`<div role="group" aria-label="Ways">${choices}</div>`, 300),
      1,
    ],
    ['one near its choices passes', drop(choices, 200), 0],
    ['one as wide as its button passes', drop(choices, 300, 300), 0],
    ['a box that stretches does not count', drop(boxes, 300), 1],
    [
      'a grid keeps its columns',
      drop(`<div style="display:grid;grid-template-columns:1fr 1fr">${choices}</div>`, 370),
      0,
    ],
    [
      'equal columns stay equal',
      `<div style="margin:16px;position:relative"><button aria-expanded="true">Pick</button><div style="position:absolute;top:32px;display:grid;grid-template-columns:1fr 1fr;width:max-content;background:#222"><button>Hidden Roles and Bluffing</button><button>Go</button></div></div>`,
      0,
    ],
    ['one no control opened is left alone', drop(choices, 370).replace(' aria-expanded="true"', ''), 0],
    [
      'fixed columns keep their size',
      drop(`<div style="display:grid;grid-template-columns:repeat(4,80px)">${choices}${choices}</div>`, 320),
      0,
    ],
    [
      'a wide menu of icons and words fails',
      drop(
        `<div style="display:grid;grid-template-columns:24px 1fr">${'<i></i><button>Go</button>'.repeat(2)}</div>`,
        370,
      ),
      1,
    ],
    [
      'a fixed column beside a stretching one keeps its size',
      drop(
        '<div style="display:grid;grid-template-columns:1fr 80px"><button style="width:180px">One</button><button>x</button></div>',
        270,
      ),
      0,
    ],
    ['a list inside an opened panel has its button', drop(`<div role="listbox">${choices}</div>`, 370, 360), 0],
    [
      'one a popover button opened fails',
      `<button popovertarget="p">Pick</button><div id="p" popover style="width:370px;padding:0;border:0">${choices}</div><script>document.getElementById('p').showPopover()</script>`,
      1,
    ],
    ['a pop-up passes', `<div role="dialog" style="width:330px">${choices}</div>`, 0],
  ])('drop-down width: %s', async (_, html, flagged) => {
    // the whole lint: it judges only the parts a page puts under review
    expect(await found(html, 'drop-width', 402, lint)).toHaveLength(flagged);
  });

  const pill = (style: string) =>
    `<div style="margin:16px"><input aria-label="Team" style="height:32px;${style}"></div>`;
  it.each([
    ['a coloured pill with words to the left fails', pill('border-radius:999px;background:#9fd0ff'), 1],
    ['a centred one passes', pill('border-radius:999px;background:#9fd0ff;text-align:center'), 0],
    ['a grey pill passes', pill('border-radius:999px;background:#222'), 0],
    ['a coloured box with corners passes', pill('border-radius:8px;background:#9fd0ff'), 0],
  ])('pill words: %s', async (_, html, flagged) => {
    expect(await found(html, 'pill-words')).toHaveLength(flagged);
  });

  it.each([
    ['a 12px paragraph fails', 12, 'word '.repeat(20), 1],
    ['a 14px paragraph passes', 14, 'word '.repeat(20), 0],
    ['a 12px caption passes', 12, 'Caption', 0, ''],
  ])('body size: %s', async (_, size, words, flagged, width = 'width:200px;') => {
    const para = `<p style="margin:16px;${width}font-size:${size}px">${words}</p>`;
    expect(await found(para, 'body-size')).toHaveLength(flagged);
  });

  it.each([
    ['a 10px gap fails', 10, [{ item: '"Two"', severity: 'fix' }]],
    ['a 12px gap passes', 12, []],
    ['no gap passes', 0, []],
  ])('gap scale: %s', async (_, gap, findings) => {
    const stack = `<div style="margin:16px"><div style="height:20px">One</div><div style="height:20px;margin-top:${gap}px">Two</div></div>`;
    expect(await found(stack, 'gap-scale')).toEqual(findings);
  });

  it.each([
    ['a field laid over a copy of its words stands between its neighbours', 'inset:0;width:100%;height:100%', 0],
    ['a smaller layer does not', 'top:12px;left:0;width:100px;height:20px', 1],
  ])('gap scale: %s', async (_, field, n) => {
    const stack = `<div style="display:flex;flex-direction:column;gap:8px;margin:16px;width:300px;padding:8px;border:1px solid #888;border-radius:12px"><div style="height:34px">Players</div><div style="position:relative;height:44px"><textarea aria-label="Line" style="position:absolute;box-sizing:border-box;margin:0;${field}"></textarea></div><div style="height:16px">Goal</div></div>`;
    expect(await found(stack, 'gap-scale')).toHaveLength(n);
  });

  it('gap scale: a 6px gap in a line of words passes', async () => {
    const words = '<p style="margin:16px">Pick a <b>game</b> and <i>a number</i> to play</p>';
    expect(await found(words, 'gap-scale')).toEqual([]);
  });

  it.each([
    [6, 'fails', 1],
    [8, 'passes', 0],
  ])('gap scale: a %ipx gap between a row of buttons %s', async (gap, _, n) => {
    const row = `<div style="display:flex;gap:${gap}px;margin:16px"><button style="height:44px">Start</button><button style="height:44px">Reset</button></div>`;
    expect(await found(row, 'gap-scale')).toHaveLength(n);
  });

  it('gap scale: pieces placed by coordinates are not spaced by choice', async () => {
    const layer = `<div style="position:relative;height:100px;margin:16px"><span style="position:absolute;top:0;left:0">One</span><span style="position:absolute;top:33px;left:0">Two</span></div>`;
    expect(await found(layer, 'gap-scale')).toEqual([]);
  });

  const row = (style: string, second = '') =>
    `<div style="display:flex;margin:16px;${style}"><span>Left</span><span ${second}>Right</span></div>`;

  it.each([
    ['between the ends', row('justify-content:space-between')],
    ['before a piece', row('', 'style="margin-left:auto"')],
  ])('gap scale: free space a layout spreads %s is not a spacing choice', async (_, html) => {
    expect(await found(html, 'gap-scale')).toEqual([]);
  });

  it.each([
    ['a 10px gap in a row still fails', row('gap:10px'), 1],
    ['a 10px margin in a row still fails', row('', 'style="margin-left:10px"'), 1],
    [
      'ends pushed apart in a column pass',
      `<div style="display:flex;flex-direction:column;height:200px;margin:16px;"><span>Top</span><span style="margin-top:auto">Bottom</span></div>`,
      0,
    ],
  ])('gap scale: %s', async (_, html, flagged) => {
    expect(await found(html, 'gap-scale')).toHaveLength(flagged);
  });

  it.each([
    [
      'a segmented option is known by its words',
      `<div style="display:flex;gap:4px;margin:16px;background:#000"><button role="radio" aria-checked="false" style="height:28px;border:0;background:#0c0c0c;color:#fff">Wishlist</button></div>`,
      0,
    ],
    [
      'an icon button, and a button whose words sit in a span, are known by them',
      `<div style="display:flex;margin:16px;background:#000"><button role="radio" aria-checked="false" style="height:28px;border:0;background:#0c0c0c;color:#fff"><span>Split</span></button><button role="radio" aria-checked="false" aria-label="Filters" style="width:32px;height:32px;border:1px solid #222;background:#000"><svg width="16" height="16"><circle cx="8" cy="8" r="6" fill="#fff"/></svg></button></div>`,
      0,
    ],
    [
      'a bare radio is not',
      `<button role="radio" aria-checked="false" aria-label="Easy" style="display:block;margin:16px;width:24px;height:24px;border:0;border-radius:12px;background:#0c0c0c"></button>`,
      1,
    ],
  ])('edge contrast: %s', async (_, html, n) => {
    expect(await found(html, 'edge-contrast')).toHaveLength(n);
  });

  it.each([
    ['a card 8px from the edge fails', '0 0 8px;width:200px;border-radius:12px', 1],
    ['a card 16px from the edge passes', '0 0 16px;width:200px;border-radius:12px', 0],
    ['a band edge to edge passes', '0 0 0', 0],
  ])('gutter: %s', async (_, style, n) => {
    expect(await found(`<div style="height:60px;background:#222;margin:16px ${style}"></div>`, 'gutter')).toHaveLength(
      n,
    );
  });

  it.each([
    ['a quiet icon button is its icon, which sits on the gutter', 'transparent', 0],
    ['a filled one is its box', '#222', 1],
  ])('gutter: %s', async (_, background, n) => {
    const button = `<div style="display:flex;justify-content:flex-end;margin-top:16px"><button aria-label="View" style="margin-right:6px;width:34px;height:34px;border:0;background:${background}"><svg width="20" height="20"><circle cx="10" cy="10" r="8" fill="#fff"/></svg></button></div>`;
    expect(await found(button, 'gutter')).toHaveLength(n);
  });

  it('gutter: nothing is judged on a desktop width', async () => {
    expect(
      await found(
        '<div style="margin:16px 0 0 8px;width:200px;height:60px;background:#222;border-radius:12px"></div>',
        'gutter',
        900,
      ),
    ).toEqual([]);
  });

  describe('icon text', () => {
    const words = 'That tick did not save, so it was undone';
    const icon = '<svg width="14" height="14"><circle cx="7" cy="7" r="6"/></svg>';
    it.each([
      [
        'an icon left at the edge of centred words fails',
        `<div style="display:flex;gap:12px;margin:16px;width:360px">${icon}<span style="flex:1;text-align:center">${words}</span></div>`,
        1,
      ],
      [
        'the two centred as one group pass',
        `<div style="display:flex;justify-content:center;gap:12px;margin:16px;width:360px">${icon}<span style="text-align:center">${words}</span></div>`,
        0,
      ],
    ])('%s', async (_, html, flagged) => {
      expect(await found(html, 'icon-text')).toHaveLength(flagged);
    });
  });

  it.each([
    ['a short button top-aligned beside a field fails', 'flex-start', 32, 1],
    ['a short button centred beside a field passes', 'center', 32, 0],
    ['a button as tall as the field passes', 'stretch', 44, 0],
  ])('row align: %s', async (_, to, tall, n) => {
    const row = (align: string, h: number) =>
      `<div style="display:flex;gap:8px;margin:16px;align-items:${align}"><input aria-label="Search" style="height:44px;box-sizing:border-box;width:200px"><button style="height:${h}px">Go</button></div>`;
    expect(await found(row(to, tall), 'row-align')).toHaveLength(n);
  });

  it('row align: a tall text area beside a button is a block, not one line of a row', async () => {
    const box = `<div style="display:flex;gap:8px;margin:16px;align-items:flex-start"><textarea aria-label="Note" style="height:120px;width:200px"></textarea><button style="height:32px">Send</button></div>`;
    expect(await found(box, 'row-align')).toEqual([]);
  });

  describe('text column', () => {
    const words = 'Your session ended while you were away so sign in again to keep going';
    const beside = (width: number) =>
      `<div style="display:flex;gap:8px;margin:16px"><span style="width:${width}px">${words}</span><button>Sign in</button></div>`;
    it.each([
      ['three lines in a thin column beside a button fail', beside(120), 1],
      ['a wide column passes', beside(220), 0],
      [
        'a button below passes',
        `<div style="margin:16px"><span style="display:block;width:120px">${words}</span><button>Sign in</button></div>`,
        0,
      ],
    ])('%s', async (_, html, flagged) => {
      expect(await found(html, 'text-column')).toHaveLength(flagged);
    });
  });

  it('spacing: labels over one column of a grid with their fields in the other are not a gap', async () => {
    const grid = `<div style="display:grid;grid-template-columns:max-content 1fr;gap:12px 16px;margin:16px;width:400px"><label for="a" style="font-size:14px">Game</label><input id="a" style="height:34px"><label for="b" style="font-size:14px">Added by</label><input id="b" style="height:34px"></div>`;
    expect(await found(grid, 'gap-scale')).toEqual([]);
  });

  it('spacing: a stack of labels is a gap', async () => {
    const stack = `<div style="margin:16px;width:400px"><p style="margin:0;font-size:14px">Game</p><p style="margin:31px 0 0;font-size:14px">Added by</p></div>`;
    expect(await found(stack, 'gap-scale')).toHaveLength(1);
  });

  describe('wrapped button', () => {
    const words = 'That tick did not save, so it was undone and you can try it once more now';
    const wrap = 'display:flex;flex-wrap:wrap;gap:12px;margin:16px;width:300px';
    const row = (btn: string) =>
      `<div style="${wrap}"><span style="flex:1;min-width:280px">${words}</span><button style="${btn}">Try again</button></div>`;
    it.each([
      ['one alone on its line narrower than the row fails', row(''), 1],
      ['a full-width one passes', row('flex:1 1 auto'), 0],
      [
        'one beside its words passes',
        `<div style="${wrap}"><span style="flex:1">Saved</span><button>Undo</button></div>`,
        0,
      ],
    ])('%s', async (_, html, flagged) => {
      expect(await found(html, 'wrapped-button')).toHaveLength(flagged);
    });
  });

  describe('wrapped text', () => {
    const row = (align: string) =>
      `<div style="display:flex;flex-wrap:wrap;gap:12px;margin:16px;width:300px"><span style="flex:1;min-width:280px;text-align:${align}">That tick did not save, so it was undone and you can try again</span><button style="flex:1 1 100%">Try again</button></div>`;
    const beside = `<div style="display:flex;flex-wrap:wrap;gap:12px;margin:16px;width:300px"><span style="flex:1">Saved</span><button>Undo</button></div>`;
    it.each([
      ['words left-aligned above a button wrapped below fail', row('left'), 1],
      ['centred ones pass', row('center'), 0],
      ['ones beside it pass', beside, 0],
    ])('%s', async (_, html, flagged) => {
      expect(await found(html, 'wrapped-text')).toHaveLength(flagged);
    });
  });

  it.each([
    ['a tall Pause beside a short Reset fails', 32, 1],
    ['two buttons of one height pass', 64, 0],
  ])('row align: %s', async (_, h, n) => {
    const row = `<div style="display:flex;gap:12px;margin:16px;align-items:center"><button style="flex:1;height:64px">Pause</button><button style="height:${h}px">Reset</button></div>`;
    expect(await found(row, 'row-align')).toHaveLength(n);
  });
});

describe.skipIf(!hasBrowser)('trying a drop-down at other widths', () => {
  it('leaves the page and its lists scrolled where they were', async () => {
    const browser = await webkit.launch();
    try {
      const page = await browser.newPage({ viewport: { width: 402, height: 260 } });
      // words that wrap at this width and not at their widest, so each trial makes the list and page shorter
      const long = '<button style="display:block">One long choice that wraps over lines</button>'.repeat(3);
      await page.setContent(
        `<div style="height:200px"></div><div style="position:relative"><button aria-expanded="true">Pick</button>` +
          `<div style="position:absolute;z-index:5;width:120px;box-shadow:0 4px 12px #000">` +
          `<div id="list" style="overflow:auto;max-height:100px">${long}</div>${long}</div></div>`,
      );
      const scrolls = () => page.evaluate(() => [window.scrollY, document.getElementById('list')!.scrollTop]);
      await page.evaluate(() => {
        document.getElementById('list')!.scrollTop = 9999;
        window.scrollTo(0, 9999);
      });
      const before = await scrolls();
      await page.evaluate(MEASURE);
      expect(await scrolls()).toEqual(before);
      expect(before.every((n) => n > 0)).toBe(true);
    } finally {
      await browser.close();
    }
  });
});
