import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { lintPage, PAGE_WIDTHS, pageStampOf, pageStates, viewsOf } from './page-lint.ts';
import { hashOf } from './stamps.ts';
import type { capture } from './capture.ts';
import type { Item } from './types.ts';

const file = (html: string) => {
  const f = path.join(mkdtempSync(path.join(tmpdir(), 'pl-')), 'index.html');
  writeFileSync(f, html);
  return f;
};
const grabOf = (items: Item[], seen: number[] = []) =>
  ((_url: string, _steps: unknown, { width = 402 }: { width?: number } = {}) => {
    seen.push(width);
    return Promise.resolve({ screen: { width, height: 300, items }, png: Buffer.from('x') });
  }) as unknown as typeof capture;
const text: Item = { id: 'a', label: 'a', kind: 'text', box: { x: 0, y: 0, w: 50, h: 20 } };

describe('lintPage', () => {
  it('measures the page at the phone and the desktop width, as loaded, with every section open and with a picture opened', async () => {
    const seen: number[] = [];
    const r = await lintPage(file('"parts":[{}]'), grabOf([text], seen));
    expect(seen).toEqual(PAGE_WIDTHS.flatMap((w) => [w, w, w]));
    expect(r.text).toContain('with a picture opened');
    expect(r.text).toContain('with every section open');
    expect(r.clean).toBe(true);
    expect(r.text).toContain('page at 402px');
    expect(r.text).toContain('page at 1470px');
  });

  it('measures a page with no open finding as loaded only, as it has no card to open', async () => {
    const seen: number[] = [];
    const r = await lintPage(file('<p>x</p>'), grabOf([text], seen));
    expect(seen).toEqual([...PAGE_WIDTHS]);
    expect(r.text).not.toContain('with a picture opened');
  });

  it('is not clean when a width has a finding that is not a marked exception', async () => {
    const off: Item = { ...text, id: 'b', box: { x: 380, y: 0, w: 50, h: 20 } };
    expect((await lintPage(file('<p>x</p>'), grabOf([off]))).clean).toBe(false);
  });

  it('measures a page taller than one picture in overlapping slices, down to its foot', async () => {
    const froms: unknown[] = [];
    const grab = ((_u: string, steps: readonly object[], { width }: { width: number }) => {
      // the widths are measured at once, so what is asked is read per width, not in call order
      if (width === 402) froms.push(steps.find((s) => 'slice' in s));
      return Promise.resolve({
        screen: { width, height: 8000, items: [text] },
        png: Buffer.from('x'),
        pageHeight: 20000,
      });
    }) as unknown as typeof capture;
    const r = await lintPage(file('<p>x</p>'), grab);
    expect(froms).toEqual([undefined, { slice: 7600 }, { slice: 15200 }]);
    expect(r.text).toContain('page at 402px (from 7600px down)');
    expect(r.text).toContain('(from 15200px down)');
    expect(r.text).not.toContain('(from 22800px down)');
  });

  it('labels a clamped last slice by where it really starts, and judges nothing twice', async () => {
    const top: Item = { id: 'a', label: 'a', kind: 'box', box: { x: 380, y: 100, w: 50, h: 20 } };
    // where each slice, by number, lands: the last is clamped
    const lands: Record<number, number> = { 0: 0, 7600: 7600, 15200: 9000 };
    const grab = ((_u: string, steps: readonly object[], { width }: { width: number }) => {
      const asked = (steps.find((s) => 'slice' in s) as { slice: number } | undefined)?.slice ?? 0;
      const scrollY = lands[asked];
      // the same off-screen item sits at abs 9100 to 9120: in slices 2 and 3
      const y = 9100 - scrollY;
      const items = scrollY ? [{ ...top, box: { ...top.box, y } }] : [text];
      return Promise.resolve({
        screen: { width, height: 8000, items },
        png: Buffer.from('x'),
        pageHeight: 17000,
        scrollY,
      });
    }) as unknown as typeof capture;
    const r = await lintPage(file('<p>x</p>'), grab);
    expect(r.text).toContain('page at 402px (from 9000px down)');
    expect(r.text).not.toContain('(from 15200px down)');
    // the item (abs 9100 to 9120, off the 402px edge) is judged in the second slice. The third, reaching it again,
    // leaves it
    const line = (re: RegExp) => r.text.split(/\npage at/).find((l) => re.test(l)) ?? '';
    expect(line(/402px \(from 7600px down\)/)).toContain('runs off');
    expect(line(/402px \(from 9000px down\)/)).toContain('all pass');
  });

  it('has every width in flight together, so one browser is not waited for by the next', async () => {
    const inFlight: number[] = [];
    let release!: () => void;
    const both = new Promise<void>((go) => (release = go));
    const grab = (async (_u: string, _s: unknown, { width }: { width: number }) => {
      inFlight.push(width);
      // neither width answers until the other has been asked: a sequential run would never get there
      if (inFlight.length === PAGE_WIDTHS.length) release();
      await both;
      return { screen: { width, height: 300, items: [text] }, png: Buffer.from('x') };
    }) as unknown as typeof capture;
    await lintPage(file('<p>x</p>'), grab);
    expect(inFlight.slice(0, PAGE_WIDTHS.length)).toEqual([...PAGE_WIDTHS]);
  });

  /** A capture of a page `height(from)` tall, noting each slice asked for at the phone's width. */
  const tall = (height: (from: number) => number, asked: number[], hold?: Promise<void>) =>
    (async (_u: string, steps: readonly object[], { width }: { width: number }) => {
      const from = (steps.find((s) => 'slice' in s) as { slice: number } | undefined)?.slice ?? 0;
      if (width === 402) asked.push(from);
      if (from) await hold;
      return { screen: { width, height: 8000, items: [text] }, png: Buffer.from('x'), pageHeight: height(from) };
    }) as unknown as typeof capture;

  it('asks for every slice the first one says there is before any of them answers', async () => {
    const asked: number[] = [];
    let release!: () => void;
    const hold = new Promise<void>((go) => (release = go));
    const done = lintPage(
      file('<p>x</p>'),
      tall(() => 20000, asked, hold),
      [402],
    );
    // the second slice never answers until released: one at a time would stop at it
    await expect.poll(() => asked).toEqual([0, 7600, 15200]);
    release();
    await done;
    expect(asked).toEqual([0, 7600, 15200]);
  });

  it('captures the rest as found when the page turns out taller than the first slice said', async () => {
    const asked: number[] = [];
    const r = await lintPage(
      file('<p>x</p>'),
      tall((from) => (from ? 17000 : 9000), asked),
      [402],
    );
    expect(asked).toEqual([0, 7600, 15200]);
    expect(r.text).toContain('(from 15200px down)');
  });

  it('leaves out, and ignores a failure of, a slice past the foot of a page that turns out shorter', async () => {
    const grab = ((_u: string, steps: readonly object[], { width }: { width: number }) => {
      const from = (steps.find((s) => 'slice' in s) as { slice: number } | undefined)?.slice ?? 0;
      if (from > 7600) return Promise.reject(new Error('no such slice'));
      const pageHeight = from ? 9000 : 20000;
      return Promise.resolve({ screen: { width, height: 8000, items: [text] }, png: Buffer.from('x'), pageHeight });
    }) as unknown as typeof capture;
    const r = await lintPage(file('<p>x</p>'), grab, [402]);
    expect(r.text).toContain('(from 7600px down)');
    expect(r.text).not.toContain('(from 15200px down)');
  });

  it('opens every section, then the first row and picture, before measuring those states', () => {
    const [loaded, open, picture] = pageStates('"parts":[{}]');
    expect(loaded[1]).toEqual([]);
    expect(open[1]).toEqual([{ run: expect.stringContaining("'.card.shut .hd'") as unknown }]);
    expect(picture[1]).toEqual([...open[1], { run: expect.stringContaining("'.card .pair figure'") as unknown }]);
  });

  it('adds no tab to a page that holds no unit', () => {
    expect(pageStates('"parts":[{}]')).toHaveLength(3);
  });

  it('stays clean on a finding that is only a warning', async () => {
    const texts: Item[] = [12, 14, 16, 22, 30].map((size, i) => ({
      id: `t${i}`,
      label: `t${i}`,
      kind: 'text',
      box: { x: 0, y: i * 60, w: 50, h: 20 },
      font: { size, weight: 400, family: 'system-ui', spacing: 0 },
    }));
    const r = await lintPage(file('<p>x</p>'), grabOf(texts));
    expect(r.text).toContain('text-sizes');
    expect(r.clean).toBe(true);
  });

  it('refuses a page where nothing was measured', async () => {
    await expect(lintPage(file('<p>x</p>'), grabOf([]))).rejects.toThrow('nothing was measured');
  });

  it('fingerprints the page by its bytes', () => {
    expect(pageStampOf(file('a'))).toBe(hashOf(Buffer.from('a')));
    expect(pageStampOf(file('a'))).not.toBe(pageStampOf(file('b')));
  });
});

describe('lintPage: a box the slice cuts', () => {
  const card: Item = {
    id: 'c',
    label: 'a box',
    kind: 'box',
    box: { x: 20, y: 250, w: 300, h: 400 },
    paint: { bg: 'rgba(255, 255, 255, 1)', border: '', radius: 12 },
  };
  const kid: Item = {
    id: 'k',
    label: '"words"',
    kind: 'text',
    box: { x: 40, y: 270, w: 50, h: 20 },
    container: 'c',
  };

  it('does not judge its padding where only part of its contents are in view', async () => {
    const r = await lintPage(file('"parts":[{}]'), grabOf([card, kid]));
    expect(r.text).not.toContain('padded');
    expect(r.clean).toBe(true);
  });

  it('still judges the padding of a box that is wholly in the slice', async () => {
    const whole: Item = { ...card, box: { x: 20, y: 50, w: 300, h: 200 } };
    const r = await lintPage(file('"parts":[{}]'), grabOf([whole, { ...kid, box: { ...kid.box, y: 52 } }]));
    expect(r.text).toContain('padded');
    expect(r.clean).toBe(false);
  });
});

describe('pageStates', () => {
  it('has the two every page has', () => {
    expect(pageStates('"parts":[{}]').map(([l]) => l)).toEqual([
      '',
      ' with every section open',
      ' with a picture opened',
    ]);
    expect(pageStates('<p>x</p>').map(([l]) => l)).toEqual(['']);
    expect(pageStates('Background').map(([l]) => l)).toEqual(['']);
  });
  it('adds the question when a background difference repeats on the page', () => {
    const s = pageStates('"parts":[{"label":"Background"}]');
    expect(s.map(([l]) => l)).toContain(' with the same-difference question');
    // a step that clicks the question only where a row shows it (nothing to click otherwise)
    expect(JSON.stringify(s)).toContain('querySelectorAll');
  });
  it('adds a state for each tab after the first', () => {
    const labels = pageStates('"units":[] "units":[] "units":[]').map(([l]) => l);
    expect(labels).toContain(' on its tab 2');
    expect(labels).toContain(' on its tab 3');
    expect(labels).not.toContain(' on its tab 4');
    expect(JSON.stringify(pageStates('"units":[] "units":[]'))).toContain('__reviewShow(1)');
    expect(pageStates('"units":[]').map(([l]) => l)).toHaveLength(1);
  });
});

describe('viewsOf', () => {
  it('limits the page lint to one view, or keeps both', () => {
    expect(viewsOf('phone')).toEqual([402]);
    expect(viewsOf('desktop')).toEqual([1470]);
    expect(viewsOf(undefined)).toEqual(PAGE_WIDTHS);
    expect(viewsOf('tablet')).toEqual(PAGE_WIDTHS);
  });
  it('measures only the chosen width', async () => {
    const seen: number[] = [];
    await lintPage(file('<p>x</p>'), grabOf([text], seen), viewsOf('phone'));
    expect(new Set(seen)).toEqual(new Set([402]));
    seen.length = 0;
    await lintPage(file('<p>x</p>'), grabOf([text], seen), viewsOf('desktop'));
    expect(new Set(seen)).toEqual(new Set([1470]));
  });
});
