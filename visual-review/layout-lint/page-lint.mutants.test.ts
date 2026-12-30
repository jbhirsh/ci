import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import type { capture } from './capture.ts';
import { lintPage, pageStampOf, pageStates } from './page-lint.ts';
import type { Item } from './types.ts';

const file = (html: string) => {
  const f = path.join(mkdtempSync(path.join(tmpdir(), 'plm-')), 'index.html');
  writeFileSync(f, html);
  return f;
};
const item = (id: string, x: number, y: number, w = 50, h = 20): Item => ({
  id,
  label: `"${id}"`,
  kind: 'text',
  box: { x, y, w, h },
});
type Slice = { screen: { width: number; height: number; items: Item[] }; pageHeight?: number };
/** a capture that answers each slice of the 402px view from `slices`, in order, and records its arguments */
const slices = (list: Slice[], calls: unknown[][] = []) => {
  let n = 0;
  return ((...args: unknown[]) => {
    if ((args[2] as { width?: number }).width !== 402)
      return Promise.resolve({
        screen: { width: 1470, height: 100, items: [item('ok', 0, 0)] },
        png: Buffer.from('x'),
      });
    calls.push(args);
    const s = list[Math.min(n++, list.length - 1)];
    return Promise.resolve({ ...s, png: Buffer.from('x') });
  }) as unknown as typeof capture;
};
const lines = (text: string) => text.split(/\n(?=page at)/);

describe('how the page is captured', () => {
  it('asks for the page as a band, at the slice height, with its steps', async () => {
    const calls: unknown[][] = [];
    await lintPage(
      file('<p>x</p>'),
      slices([{ screen: { width: 402, height: 300, items: [item('a', 0, 0)] } }], calls),
      [402],
    );
    expect(calls).toHaveLength(1);
    const [url, steps, options] = calls[0];
    const { width, height, open, scope, band } = options as Record<string, unknown>;
    expect(String(url)).toMatch(/^file:\/\/.*index\.html#lint$/);
    expect(steps).toEqual([]);
    expect([width, height, open, scope, band]).toEqual([402, 8000, undefined, undefined, true]);
  });
  it('opens every section, and a picture, with these steps', () => {
    const [loaded, open, picture] = pageStates('"parts":[{}]');
    expect(loaded[1]).toEqual([]);
    expect(open[1]).toEqual([{ run: "document.querySelectorAll('.card.shut .hd').forEach((h) => h.click())" }]);
    expect(picture[1]).toHaveLength(2);
    expect(picture[1][0]).toEqual(open[1][0]);
    expect(JSON.stringify(picture[1][1])).toContain("v('.card .pair figure')");
  });
  it('adds the question after the other states, opening sections first', () => {
    const s = pageStates('"parts":[{"label":"Background"}] "units":[] "units":[]');
    expect(s.map(([l]) => l)).toEqual([
      '',
      ' with every section open',
      ' with a picture opened',
      ' with the same-difference question',
      ' on its tab 2',
    ]);
    expect(s[3][1]).toHaveLength(2);
    expect(JSON.stringify(s[3][1][1])).toContain('Background');
    expect(s[4][1]).toEqual([{ run: 'window.__reviewShow(1)' }, s[1][1][0]]);
  });
  it('fingerprints with 16 hex digits', () => {
    expect(pageStampOf(file('a'))).toMatch(/^[0-9a-f]{16}$/);
  });
});

describe('slices of a tall page', () => {
  it('judges no thumb zone: a slice’s height is not a phone’s', async () => {
    const button: Item = {
      ...item('go', 16, 100, 370, 44),
      kind: 'control',
      style: { bg: 'rgb(10, 122, 255)' } as Item['style'],
    };
    const view = { top: 0, height: 8000, scrolls: false, popup: false, loading: false, content: [button.box] };
    const screen = { width: 402, height: 160, items: [button], view };
    const r = await lintPage(file('<p>x</p>'), slices([{ screen, pageHeight: 160 }]), [402]);
    expect(r.text).not.toContain('floats over empty space');
  });
  const off = (id: string, y: number, h = 20) => item(id, 380, y, 50, h);
  it('takes one slice of a page exactly as tall as one, and says nothing of where it starts', async () => {
    const calls: unknown[][] = [];
    const r = await lintPage(
      file('<p>x</p>'),
      slices([{ screen: { width: 402, height: 8000, items: [item('a', 0, 0)] }, pageHeight: 8000 }], calls),
      [402],
    );
    expect(calls).toHaveLength(1);
    expect(r.text).not.toContain('from');
  });
  it('takes a second slice of a page a pixel taller than one slice and its overlap', async () => {
    const calls: unknown[][] = [];
    const r = await lintPage(
      file('<p>x</p>'),
      slices([{ screen: { width: 402, height: 8000, items: [item('a', 0, 0)] }, pageHeight: 8001 }], calls),
      [402],
    );
    expect(calls).toHaveLength(2);
    expect(r.text).toContain('(from 7600px down)');
  });
  it('judges an item once: the first slice judges all, the next what is new or was cut', async () => {
    const r = await lintPage(
      file('<p>x</p>'),
      slices([
        {
          screen: { width: 402, height: 8000, items: [off('above', -30), off('first', 100)] },
          pageHeight: 8500,
        },
        {
          // page 7600 + y: `same` ends at 8000, where the first slice stopped judging; `fresh` ends past it
          screen: { width: 402, height: 1000, items: [off('same', 380), off('fresh', 400)] },
          pageHeight: 8500,
        },
      ]),
      [402],
    );
    const [first, second] = lines(r.text);
    expect(first).toContain('"above"');
    expect(first).toContain('"first"');
    expect(second).toContain('"fresh"');
    expect(second).not.toContain('"same"');
    expect(r.clean).toBe(false);
  });
  it('keeps a finding on an item the slice cuts, when it is not about padding', async () => {
    const cut = item('cut', 380, -5, 50, 20);
    const r = await lintPage(file('<p>x</p>'), slices([{ screen: { width: 402, height: 300, items: [cut] } }]), [402]);
    expect(r.text).toContain('"cut"');
    expect(r.clean).toBe(false);
  });
});

describe('a box at the slice edge', () => {
  const card = (y: number, h: number): Item => ({
    id: 'c',
    label: 'a box',
    kind: 'box',
    box: { x: 20, y, w: 300, h },
    paint: { bg: 'rgba(255, 255, 255, 1)', border: '', radius: 12 },
  });
  const kid = (y: number): Item => ({
    id: 'k',
    label: '"words"',
    kind: 'text',
    box: { x: 40, y, w: 50, h: 20 },
    container: 'c',
  });
  const padded = async (items: Item[]) =>
    (await lintPage(file('<p>x</p>'), slices([{ screen: { width: 402, height: 300, items } }]), [402])).text.includes(
      'padded',
    );
  it('is judged when it reaches half a pixel past the top or bottom, and not beyond', async () => {
    expect(await padded([card(-0.5, 200), kid(1.5)])).toBe(true);
    expect(await padded([card(-0.6, 200), kid(1.4)])).toBe(false);
    expect(await padded([card(50, 250.5), kid(52)])).toBe(true);
    expect(await padded([card(50, 250.6), kid(52)])).toBe(false);
  });
  it('is found by its own id, whatever the order of the items', async () => {
    expect(await padded([kid(270), card(250, 400)])).toBe(false);
    expect(await padded([kid(52), card(50, 200)])).toBe(true);
  });
});
