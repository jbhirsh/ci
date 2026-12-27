// A real page per design number, with a piece to flag and one to leave, in WebKit (ci#317 step 8).
// Pages here settle disputed findings and misses. Skipped without WebKit.
import { existsSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { webkit } from 'playwright';
import { describe, expect, it } from 'vitest';
import { numberFindings } from './numbers.ts';
import { sharedCapture } from './test-capture.ts';

const read = sharedCapture();
const hasBrowser = (() => {
  try {
    return existsSync(webkit.executablePath());
  } catch {
    return false;
  }
})();

const found = async (body: string, rule: string, width = 402) => {
  const f = path.join(mkdtempSync(path.join(tmpdir(), 'nm-')), 'index.html');
  writeFileSync(
    f,
    `<!doctype html><meta charset="utf-8"><body style="margin:0;font:14px/20px system-ui;background:#000;color:#fff">${body}`,
  );
  const { screen } = await read(`file://${f}`, { width, height: 700 });
  return numberFindings(screen)
    .filter((x) => x.rule === rule)
    .map((x) => ({ item: screen.items.find((i) => i.id === x.item)?.label, severity: x.severity }));
};

describe.skipIf(!hasBrowser)('the design numbers on real pages', () => {
  const sw = (bg: string) =>
    `<button role="switch" aria-checked="false" aria-label="Sound" style="display:block;margin:16px;width:52px;height:32px;border:0;border-radius:16px;background:${bg}"></button>`;

  it('edge contrast: a faint field border fails, a clear one passes', async () => {
    const field = (border: string) =>
      `<input aria-label="Name" style="display:block;margin:16px;width:300px;height:44px;box-sizing:border-box;background:#000;color:#fff;border:1px solid ${border}">`;
    expect(await found(field('#222'), 'edge-contrast')).toHaveLength(1);
    expect(await found(field('#888'), 'edge-contrast')).toEqual([]);
  });

  it('edge contrast: a faint switch fails, a filled one passes', async () => {
    expect(await found(sw('#1c1c1c'), 'edge-contrast')).toHaveLength(1);
    expect(await found(sw('#8a8a8a'), 'edge-contrast')).toEqual([]);
  });

  it('edge contrast: a rule above a row of words is a divider, not an outline, so it is not judged', async () => {
    const row = (border: string) =>
      `<label style="display:flex;gap:8px;margin:16px;width:300px;padding-top:12px;border:${border};color:#fff"><input type="checkbox" aria-label="Bonus"><span>Longest route</span></label>`;
    expect(
      await found(row('0 solid #222').replace('border:0 solid #222', 'border-top:1px solid #222'), 'edge-contrast'),
    ).toEqual([]);
    expect(await found(row('1px solid #222'), 'edge-contrast')).toHaveLength(1);
  });

  it('edge contrast: a field over a picture, or a disabled one, is not judged', async () => {
    const over = `<div style="background:linear-gradient(#000,#111);padding:16px"><input aria-label="Name" style="width:300px;height:44px;background:#000;border:1px solid #222"></div>`;
    expect(await found(over, 'edge-contrast')).toEqual([]);
    const off = `<input disabled aria-label="Name" style="display:block;margin:16px;width:300px;height:44px;background:#000;border:1px solid #222">`;
    expect(await found(off, 'edge-contrast')).toEqual([]);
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

    it('a capped row with no room to grow passes', async () => {
      // a capped row with a column beside it has no room to grow into
      const columns = `<div style="display:flex;gap:8px;width:668px"><div style="display:flex;gap:8px;max-width:360px"><p style="margin:0;flex:1">${words}</p><a href="#p4" style="flex:none;width:60px;height:44px">p. 4</a></div><aside style="width:300px;height:80px">Side</aside></div>`;
      expect(await found(columns, 'early-wrap', 900)).toEqual([]);
      // nor is the margin round a centred row
      const centred = `<div style="width:900px"><div style="display:flex;gap:8px;max-width:400px;margin:0 auto"><p style="margin:0;flex:1">${words}</p><a href="#p4" style="flex:none;width:60px;height:44px">p. 4</a></div></div>`;
      expect(await found(centred, 'early-wrap', 900)).toEqual([]);
    });

    it('two tiles, and words that fill a ragged row, pass', async () => {
      // two tiles side by side are not words and their citation
      const tile = (t: string) => `<div style="width:150px"><p>${t}</p></div>`;
      expect(
        await found(
          `<div style="display:flex;gap:8px;margin:16px">${tile('Longest continuous route bonus')}${tile('Most completed tickets bonus')}</div>`,
          'early-wrap',
        ),
      ).toEqual([]);
      // words that fill the row and wrap before a long word leave a ragged edge, not spare room
      expect(
        await found(spaced(`<p style="flex:1">short words then ${'W'.repeat(40)}</p>`), 'early-wrap', 900),
      ).toEqual([]);
    });

    // words that run up to a chip on the right are not held to the line length
    const long = line('flex:1').replace('word '.repeat(30).trim(), 'word '.repeat(60).trim()).replace('700px', '860px');
    const cited = long.replace('<button', '<a href="#p4"').replace('</button>', '</a>');

    it('words up to a chip on the right pass, the line length too', async () => {
      expect(await found(cited, 'line-length', 900)).toEqual([]);
      expect(await found(long, 'line-length', 900)).toHaveLength(1);
    });

    it('words that fit on one line beside their citation pass, and a side column is no part of them', async () => {
      // so are words that fit on one line beside their citation
      const oneLine = cited.replace('word '.repeat(60).trim(), 'word '.repeat(17).trim());
      expect(await found(oneLine, 'line-length', 900)).toEqual([]);
      // a page's own side column is not a piece that goes with the words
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
    expect(await found(h, 'line-length', 1400)).toEqual([]);
  });

  it('body size: a 12px paragraph fails, a 14px one passes, and a 12px caption passes', async () => {
    const para = (size: number) => `<p style="margin:16px;width:200px;font-size:${size}px">${'word '.repeat(20)}</p>`;
    expect(await found(para(12), 'body-size')).toHaveLength(1);
    expect(await found(para(14), 'body-size')).toEqual([]);
    expect(await found('<p style="margin:16px;font-size:12px">Caption</p>', 'body-size')).toEqual([]);
  });

  it('gap scale: a 10px gap fails, a 12px gap passes', async () => {
    const stack = (gap: number) =>
      `<div style="margin:16px"><div style="height:20px">One</div><div style="height:20px;margin-top:${gap}px">Two</div></div>`;
    expect(await found(stack(10), 'gap-scale')).toEqual([{ item: '"Two"', severity: 'fix' }]);
    expect(await found(stack(12), 'gap-scale')).toEqual([]);
    expect(await found(stack(0), 'gap-scale')).toEqual([]);
  });

  it('gap scale: a field laid over a copy of its words stands between its neighbours, a smaller layer does not', async () => {
    const stack = (field: string) =>
      `<div style="display:flex;flex-direction:column;gap:8px;margin:16px;width:300px;padding:8px;border:1px solid #888;border-radius:12px"><div style="height:34px">Players</div><div style="position:relative;height:44px"><textarea aria-label="Line" style="position:absolute;box-sizing:border-box;margin:0;${field}"></textarea></div><div style="height:16px">Goal</div></div>`;
    expect(await found(stack('inset:0;width:100%;height:100%'), 'gap-scale')).toEqual([]);
    expect(await found(stack('top:12px;left:0;width:100px;height:20px'), 'gap-scale')).toHaveLength(1);
  });

  it('gap scale: a 6px gap in a line of words passes', async () => {
    const words = '<p style="margin:16px">Pick a <b>game</b> and <i>a number</i> to play</p>';
    expect(await found(words, 'gap-scale')).toEqual([]);
  });

  it('gap scale: a row of buttons is judged by the gap between them', async () => {
    const row = (gap: number) =>
      `<div style="display:flex;gap:${gap}px;margin:16px"><button style="height:44px">Start</button><button style="height:44px">Reset</button></div>`;
    expect(await found(row(6), 'gap-scale')).toHaveLength(1);
    expect(await found(row(8), 'gap-scale')).toEqual([]);
  });

  it('gap scale: pieces placed by coordinates are not spaced by choice', async () => {
    const layer = (top: number) =>
      `<div style="position:relative;height:100px;margin:16px"><span style="position:absolute;top:0;left:0">One</span><span style="position:absolute;top:${top}px;left:0">Two</span></div>`;
    expect(await found(layer(33), 'gap-scale')).toEqual([]);
    const flow = `<div style="margin:16px"><div style="height:20px">One</div><div style="height:20px;margin-top:10px">Two</div></div>`;
    expect(await found(flow, 'gap-scale')).toHaveLength(1);
  });

  const row = (style: string, second = '') =>
    `<div style="display:flex;margin:16px;${style}"><span>Left</span><span ${second}>Right</span></div>`;

  it('gap scale: free space a layout spreads is not a spacing choice', async () => {
    expect(await found(row('justify-content:space-between'), 'gap-scale')).toEqual([]);
    expect(await found(row('', 'style="margin-left:auto"'), 'gap-scale')).toEqual([]);
  });

  it('gap scale: a 10px gap or margin in the same row still fails', async () => {
    expect(await found(row('gap:10px'), 'gap-scale')).toHaveLength(1);
    expect(await found(row('', 'style="margin-left:10px"'), 'gap-scale')).toHaveLength(1);
    const col = (style: string) =>
      `<div style="display:flex;flex-direction:column;height:200px;margin:16px;${style}"><span>Top</span><span style="margin-top:auto">Bottom</span></div>`;
    expect(await found(col(''), 'gap-scale')).toEqual([]);
  });

  it('edge contrast: a segmented option, an icon button and a button whose words sit in a span are known by them, a bare radio is not', async () => {
    const seg = `<div style="display:flex;gap:4px;margin:16px;background:#000"><button role="radio" aria-checked="false" style="height:28px;border:0;background:#0c0c0c;color:#fff">Wishlist</button></div>`;
    expect(await found(seg, 'edge-contrast')).toEqual([]);
    const nested = `<div style="display:flex;margin:16px;background:#000"><button role="radio" aria-checked="false" style="height:28px;border:0;background:#0c0c0c;color:#fff"><span>Split</span></button><button role="radio" aria-checked="false" aria-label="Filters" style="width:32px;height:32px;border:1px solid #222;background:#000"><svg width="16" height="16"><circle cx="8" cy="8" r="6" fill="#fff"/></svg></button></div>`;
    expect(await found(nested, 'edge-contrast')).toEqual([]);
    const bare = `<button role="radio" aria-checked="false" aria-label="Easy" style="display:block;margin:16px;width:24px;height:24px;border:0;border-radius:12px;background:#0c0c0c"></button>`;
    expect(await found(bare, 'edge-contrast')).toHaveLength(1);
  });

  it('gutter: a card 8px from the edge fails, 16px passes, and a band edge to edge passes', async () => {
    const card = (x: number) =>
      `<div style="margin:16px 0 0 ${x}px;width:200px;height:60px;background:#222;border-radius:12px"></div>`;
    expect(await found(card(8), 'gutter')).toHaveLength(1);
    expect(await found(card(16), 'gutter')).toEqual([]);
    expect(await found('<div style="height:44px;background:#222;margin-top:16px"></div>', 'gutter')).toEqual([]);
  });

  it('gutter: a quiet icon button is its icon, which sits on the gutter, while a filled one is its box', async () => {
    const button = (style: string) =>
      `<div style="display:flex;justify-content:flex-end;margin-top:16px"><button aria-label="View" style="margin-right:6px;width:34px;height:34px;border:0;${style}"><svg width="20" height="20"><circle cx="10" cy="10" r="8" fill="#fff"/></svg></button></div>`;
    expect(await found(button('background:transparent'), 'gutter')).toEqual([]);
    expect(await found(button('background:#222'), 'gutter')).toHaveLength(1);
  });

  it('gutter: nothing is judged on a desktop width', async () => {
    expect(
      await found(
        '<div style="margin:16px 0 0 8px;width:200px;height:60px;background:#222;border-radius:12px"></div>',
        'gutter',
        1470,
      ),
    ).toEqual([]);
  });

  it('icon text: an icon left at the edge of centred words fails, the two centred as one group pass', async () => {
    const words = 'That tick did not save, so it was undone';
    const bad = `<div style="display:flex;gap:12px;margin:16px;width:360px"><svg width="14" height="14"><circle cx="7" cy="7" r="6"/></svg><span style="flex:1;text-align:center">${words}</span></div>`;
    const good = `<div style="display:flex;justify-content:center;gap:12px;margin:16px;width:360px"><svg width="14" height="14"><circle cx="7" cy="7" r="6"/></svg><span style="text-align:center">${words}</span></div>`;
    expect(await found(bad, 'icon-text')).toHaveLength(1);
    expect(await found(good, 'icon-text')).toEqual([]);
  });

  it('row align: a short button top-aligned beside a field fails, one centred or as tall passes', async () => {
    const row = (align: string, h: number) =>
      `<div style="display:flex;gap:8px;margin:16px;align-items:${align}"><input aria-label="Search" style="height:44px;box-sizing:border-box;width:200px"><button style="height:${h}px">Go</button></div>`;
    expect(await found(row('flex-start', 32), 'row-align')).toHaveLength(1);
    expect(await found(row('center', 32), 'row-align')).toEqual([]);
    expect(await found(row('stretch', 44), 'row-align')).toEqual([]);
  });

  it('row align: a tall text area beside a button is a block, not one line of a row', async () => {
    const box = `<div style="display:flex;gap:8px;margin:16px;align-items:flex-start"><textarea aria-label="Note" style="height:120px;width:200px"></textarea><button style="height:32px">Send</button></div>`;
    expect(await found(box, 'row-align')).toEqual([]);
  });

  it('text column: three lines in a thin column beside a button fail, a wide column or a button below passes', async () => {
    const words = 'Your session ended while you were away so sign in again to keep going';
    const thin = `<div style="display:flex;gap:8px;margin:16px"><span style="width:120px">${words}</span><button>Sign in</button></div>`;
    expect(await found(thin, 'text-column')).toHaveLength(1);
    const wide = `<div style="display:flex;gap:8px;margin:16px"><span style="width:220px">${words}</span><button>Sign in</button></div>`;
    expect(await found(wide, 'text-column')).toEqual([]);
    const below = `<div style="margin:16px"><span style="display:block;width:120px">${words}</span><button>Sign in</button></div>`;
    expect(await found(below, 'text-column')).toEqual([]);
  });

  it('spacing: labels over one column of a grid with their fields in the other are not a gap, a stack of them is', async () => {
    const grid = `<div style="display:grid;grid-template-columns:max-content 1fr;gap:12px 16px;margin:16px;width:400px"><label for="a" style="font-size:14px">Game</label><input id="a" style="height:34px"><label for="b" style="font-size:14px">Added by</label><input id="b" style="height:34px"></div>`;
    expect(await found(grid, 'gap-scale')).toEqual([]);
    const stack = `<div style="margin:16px;width:400px"><p style="margin:0;font-size:14px">Game</p><p style="margin:31px 0 0;font-size:14px">Added by</p></div>`;
    expect(await found(stack, 'gap-scale')).toHaveLength(1);
  });

  it('wrapped button: one alone on its line narrower than the row fails, a full-width one or one beside its words passes', async () => {
    const words = 'That tick did not save, so it was undone and you can try it once more now';
    const row = (btn: string) =>
      `<div style="display:flex;flex-wrap:wrap;gap:12px;margin:16px;width:300px"><span style="flex:1;min-width:280px">${words}</span><button style="${btn}">Try again</button></div>`;
    expect(await found(row(''), 'wrapped-button')).toHaveLength(1);
    expect(await found(row('flex:1 1 auto'), 'wrapped-button')).toEqual([]);
    const beside = `<div style="display:flex;flex-wrap:wrap;gap:12px;margin:16px;width:300px"><span style="flex:1">Saved</span><button>Undo</button></div>`;
    expect(await found(beside, 'wrapped-button')).toEqual([]);
  });

  it('wrapped text: words left-aligned above a button wrapped below fail, centred ones or ones beside it pass', async () => {
    const row = (align: string) =>
      `<div style="display:flex;flex-wrap:wrap;gap:12px;margin:16px;width:300px"><span style="flex:1;min-width:280px;text-align:${align}">That tick did not save, so it was undone and you can try again</span><button style="flex:1 1 100%">Try again</button></div>`;
    expect(await found(row('left'), 'wrapped-text')).toHaveLength(1);
    expect(await found(row('center'), 'wrapped-text')).toEqual([]);
    const beside = `<div style="display:flex;flex-wrap:wrap;gap:12px;margin:16px;width:300px"><span style="flex:1">Saved</span><button>Undo</button></div>`;
    expect(await found(beside, 'wrapped-text')).toEqual([]);
  });

  it('row align: a tall Pause beside a short Reset fails, two buttons of one height pass', async () => {
    const row = (h: number) =>
      `<div style="display:flex;gap:12px;margin:16px;align-items:center"><button style="flex:1;height:64px">Pause</button><button style="height:${h}px">Reset</button></div>`;
    expect(await found(row(32), 'row-align')).toHaveLength(1);
    expect(await found(row(64), 'row-align')).toEqual([]);
  });
});
