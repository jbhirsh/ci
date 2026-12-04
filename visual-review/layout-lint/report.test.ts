import { describe, expect, it } from 'vitest';
import { failed, printed, rows } from './report.ts';
import { roomText } from './rules.ts';
import type { Finding, Item, Screen } from './types.ts';

const it1 = (id: string, y: number, key?: string): Item => ({
  id,
  label: id,
  kind: 'box',
  key,
  box: { x: 0, y, w: 10, h: 10 },
});
const build: Screen = { width: 402, height: 800, items: [it1('a', 50, 'k'), it1('b', 10)] };
const mock: Screen = { width: 402, height: 800, items: [it1('m', 40, 'k')] };
const finding = (item: string, severity: Finding['severity'], reason?: string): Finding => ({
  rule: 'centred',
  severity,
  item,
  title: `${item} is off`,
  measured: '1px',
  reason,
});

describe('rows', () => {
  it('lists fixes first, then deliberate ones, in reading order, then one matched row', () => {
    const r = rows(
      [finding('a', 'deliberate', 'optical'), finding('a', 'fix'), finding('b', 'fix')],
      build,
      mock,
      10,
    );
    expect(r.map((x) => [x.n, x.mark, x.item])).toEqual([
      [1, 'fix', 'b'],
      [2, 'fix', 'a'],
      [3, 'deliberate', 'a'],
      [4, 'matched', undefined],
    ]);
    expect(r[3].title).toBe('7 more passing checks on the whole screen');
  });

  it('gives a fix no second line (the console asks "Exception? Why?") and a deliberate one its reason', () => {
    const r = rows(
      [finding('a', 'fix'), finding('b', 'deliberate', 'optical')],
      build,
      undefined,
      5,
    );
    expect(r[0].detail).toBe('');
    expect(r[1].detail).toBe('Deliberate: optical');
  });

  it('points at the item on the build and its pair on the mock by key', () => {
    const [row] = rows([finding('a', 'fix')], build, mock, 3);
    expect(row.buildAt).toEqual({ x: 0, y: 50, w: 10, h: 10 });
    expect(row.mockAt).toEqual({ x: 0, y: 40, w: 10, h: 10 });
  });

  it("points a mock's own finding at the mock, and says so", () => {
    const [row] = rows([{ ...finding('m', 'fix'), side: 'mock' }], build, mock, 3);
    expect(row.title).toBe('In the mock: m is off');
    expect(row.mockAt).toEqual({ x: 0, y: 40, w: 10, h: 10 });
    expect(row.buildAt).toBeUndefined();
  });

  it('never reports a negative count of matches', () => {
    const r = rows([finding('a', 'fix'), finding('b', 'fix')], build, undefined, 1);
    expect(r.at(-1)?.title).toBe('0 more passing checks on the whole screen');
  });
});

describe('printed and failed', () => {
  it('says all pass when there is nothing', () => {
    expect(printed([], 12)).toBe('layout lint: 12 checks, all pass');
  });
  it('prints the numbers and the question', () => {
    const out = printed([finding('a', 'fix')], 9);
    expect(out).toContain('layout lint: 1 of 9 checks');
    expect(out).toContain('Exception? Why?');
    expect(printed([{ ...finding('a', 'fix'), side: 'mock' }], 9)).toContain('centred (mock)');
  });
  it('fails only for a finding that is not a marked exception', () => {
    expect(failed([finding('a', 'deliberate', 'x')])).toBe(false);
    expect(failed([finding('a', 'deliberate', 'x'), finding('b', 'fix')])).toBe(true);
  });
});

describe('printed, a finding in the mock', () => {
  it('says a (mock) finding fails the pair too', () => {
    const f = {
      rule: 'on-screen',
      side: 'mock',
      severity: 'fix',
      title: 't',
      measured: 'm',
      item: 'i',
    } as unknown as Finding;
    expect(printed([f], 5)).toContain('(mock) is a slip in the mock itself');
    expect(printed([{ ...f, side: undefined }], 5)).not.toContain('slip in the mock');
  });
});

describe('rows, the place a row sits in', () => {
  const at = (id: string, x: number, y: number, h = 20): Item => ({
    id,
    label: id,
    kind: 'text',
    box: { x, y, w: 40, h },
  });
  const drift = (item: string): Finding => ({
    rule: 'matches-mock',
    severity: 'fix',
    item,
    title: `${item} is missing`,
    measured: '',
    drift: 'missing',
    name: item,
  });

  it('puts items on one line of the mock in one group, and a far one in another', () => {
    const m: Screen = {
      width: 1000,
      height: 1000,
      items: [at('a', 0, 10), at('b', 200, 14), at('c', 0, 500)],
    };
    const out = rows([drift('a'), drift('b'), drift('c')], { ...m, items: [] }, m, 3);
    const group = (n: string) => out.find((r) => r.name === n)?.group;
    expect(group('a')).toBe(group('b'));
    expect(group('c')).not.toBe(group('a'));
    expect(out.find((r) => r.name === 'a')?.kind).toBe('missing');
  });

  it('leaves a row about the whole component out of every group', () => {
    const m: Screen = {
      width: 1000,
      height: 1000,
      items: [
        { id: 'root', label: 'root', kind: 'box', box: { x: 0, y: 0, w: 1000, h: 1000 } },
        at('a', 0, 10),
        at('b', 200, 14),
      ],
    };
    const out = rows([drift('root'), drift('a'), drift('b')], { ...m, items: [] }, m, 3);
    const group = (n: string) => out.find((r) => r.name === n)?.group;
    expect(group('a')).toBe(group('b'));
    expect(group('root')).not.toBe(group('a'));
  });
});

describe('rows, what is above a difference in height', () => {
  const t = (id: string, y: number, h: number, key?: string): Item => ({
    id,
    label: id,
    kind: 'text',
    key,
    box: { x: 0, y, w: 100, h },
  });

  it('gives the nearest item above on each side, never one that holds it', () => {
    const b: Screen = {
      width: 400,
      height: 400,
      items: [t('title', 0, 20), t('far', 0, 5), t('head', 40, 20, 'head#1')],
    };
    const m: Screen = {
      width: 400,
      height: 400,
      items: [t('title', 0, 20), t('head', 44, 20, 'head#1')],
    };
    const f: Finding = {
      rule: 'matches-mock',
      severity: 'fix',
      item: 'head',
      other: 'head',
      title: 'head differs',
      measured: '',
      drift: 'differs',
      name: 'head',
      parts: [{ dir: 'higher', label: 'Higher', amount: '4px' }],
    } as unknown as Finding;
    const r = rows([f], b, m, 3)[0];
    expect(r.above?.build).toEqual({ x: 0, y: 0, w: 100, h: 20 });
    expect(r.above?.mock).toEqual({ x: 0, y: 0, w: 100, h: 20 });
  });

  it('skips a row that spans the page, which the mock draws and the build does not', () => {
    const wide: Item = {
      id: 'row',
      label: 'a box',
      kind: 'box',
      box: { x: 0, y: 0, w: 1400, h: 57 },
    };
    const button = { ...t('button', 0, 34), box: { x: 700, y: 0, w: 150, h: 34 } };
    const item = (y: number): Item => ({
      ...t('head', y, 20, 'head#1'),
      box: { x: 710, y, w: 120, h: 20 },
    });
    const b: Screen = { width: 1470, height: 900, items: [button, item(50)] };
    const m: Screen = { width: 1470, height: 900, items: [wide, button, item(70)] };
    const f = {
      rule: 'matches-mock',
      severity: 'fix',
      item: 'head',
      other: 'head',
      title: 'head differs',
      measured: '',
      drift: 'differs',
      name: 'head',
      parts: [{ dir: 'higher', label: 'Higher', amount: '20px' }],
    } as unknown as Finding;
    const r = rows([f], b, m, 3)[0];
    expect(r.above?.mock).toEqual(button.box);
    expect(r.above?.build).toEqual(button.box);
  });

  it('still takes a wide heading when nothing nearer is above', () => {
    const wide: Item = {
      id: 'h',
      label: 'Title',
      kind: 'text',
      box: { x: 0, y: 0, w: 300, h: 20 },
    };
    const item: Item = { ...t('head', 40, 20, 'head#1'), box: { x: 0, y: 40, w: 100, h: 20 } };
    const s: Screen = { width: 400, height: 400, items: [wide, item] };
    const f = {
      rule: 'matches-mock',
      severity: 'fix',
      item: 'head',
      other: 'head',
      title: 'head differs',
      measured: '',
      drift: 'differs',
      name: 'head',
      parts: [{ dir: 'higher', label: 'Higher', amount: '4px' }],
    } as unknown as Finding;
    expect(rows([f], s, s, 3)[0].above?.build).toEqual(wide.box);
  });
});

describe('rows: a piece of main the mock lacks', () => {
  it('keeps the name of the finding, as no picture holds the piece', () => {
    const f = {
      rule: 'mock-edit',
      severity: 'fix',
      item: 'i9',
      other: 'i9',
      title: '"Classic" is in main but missing from the mock',
      measured: '',
      drift: 'missing',
      name: '"Classic"',
      side: 'mock',
    } as unknown as Finding;
    const s: Screen = { width: 400, height: 400, items: [] };
    expect(rows([f], s, s, 3)[0].name).toBe('"Classic"');
    const at = { x: 5, y: 6, w: 7, h: 8 };
    const r = rows([{ ...f, at }], s, s, 3)[0];
    expect(r.mockAt).toEqual(at);
    expect(r.buildAt).toEqual(at);
  });
});

describe('rows: a slip about one piece', () => {
  it('carries the numbers it measured, short, for the card to show', () => {
    const items: Item[] = [
      { id: 'a', label: '"Social"', kind: 'control', box: { x: 0, y: 0, w: 100, h: 50 } },
    ];
    const found: Finding = {
      rule: 'centred',
      severity: 'fix',
      item: 'a',
      title: '"Social" sits a little too high in its box',
      measured:
        'ink centre is -0.13px across and -1.11px down from the middle of "Social" (limit 1px)',
    };
    const r = rows([found], { width: 402, height: 300, items }, undefined, 5);
    expect(r[0].measured).toBe('1.11px too high, 0.13px too far left');
    expect(r[0].detail).toBe('');
  });

  it('says a tap area short, and a centring in one phrase each way', () => {
    const items: Item[] = [
      { id: 'a', label: '"Go"', kind: 'control', box: { x: 0, y: 0, w: 100, h: 50 } },
    ];
    const slip = (measured: string): Finding => ({
      rule: 'centred',
      severity: 'fix',
      item: 'a',
      title: 't',
      measured,
    });
    const m = (measured: string) =>
      rows([slip(measured)], { width: 402, height: 300, items }, undefined, 5)[0].measured;
    expect(m('tap area 179 by 33px (at least 44)')).toBe('179×33px, needs 44');
    expect(m('ink centre is 0px across and 0.9px down from the middle of "Go" (limit 0.5px)')).toBe(
      '0.9px too low',
    );
    expect(m('ink centre is 0.6px across and 0px down from the middle of "Go" (limit 0.5px)')).toBe(
      '0.6px too far right',
    );
    expect(m('something else (limit 1px)')).toBe('something else');
  });
});

describe('a padding measure written with a negative room', () => {
  it('is said as content that sticks out', () => {
    const f: Finding = {
      ...finding('a', 'fix'),
      measured:
        '-9px on the top side against 29px on the other (the contents should sit at least 6px from each edge, or evenly)',
    };
    const [row] = rows([f], build, undefined, 1);
    expect(row.measured).toBe('sticks out 9px above the box (29px of room on the bottom)');
    // the same finding in the new wording, and a room that is not negative, read the same way
    const again = rows(
      [{ ...f, measured: roomText(-9, 'top', 29, 'rule') }],
      build,
      undefined,
      1,
    )[0];
    expect(again.measured).toBe(row.measured);
    const ok = { ...f, measured: roomText(2, 'left', 98, 'rule') };
    expect(rows([ok], build, undefined, 1)[0].measured).toBe(
      '2px of room on the left, 98px on the right',
    );
  });
});
