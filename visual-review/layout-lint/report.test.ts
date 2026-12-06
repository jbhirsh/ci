import { describe, expect, it } from 'vitest';
import { failed, printed, rows } from './report.ts';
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
    expect(r[3].title).toBe('7 other checks matched');
  });

  it('asks "Exception? Why?" of a fix and gives a deliberate one its reason', () => {
    const r = rows(
      [finding('a', 'fix'), finding('b', 'deliberate', 'optical')],
      build,
      undefined,
      5,
    );
    expect(r[0].detail).toBe('Exception? Why?');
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
    expect(r.at(-1)?.title).toBe('0 other checks matched');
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
  it('prints a note with its own mark and no question, and never fails for it', () => {
    const out = printed([finding('a', 'note')], 9);
    expect(out).toContain('i centred: a is off');
    expect(out).toContain('a note: nothing fails');
    expect(out).not.toContain('Exception? Why?');
    expect(failed([finding('a', 'note')])).toBe(false);
  });
  it('heads a run with only notes as all passing', () => {
    expect(printed([finding('a', 'note')], 9).split('\n')[0]).toBe(
      'layout lint: 9 checks, all pass, 1 note',
    );
    expect(printed([finding('a', 'note'), finding('b', 'fix')], 9).split('\n')[0]).toBe(
      'layout lint: 1 of 9 checks',
    );
  });
  it('says a mock-side note fails nothing', () => {
    const out = printed([{ ...finding('m', 'note'), side: 'mock' }], 9);
    expect(out).toContain('centred (mock)');
    expect(out).not.toContain('fails the pair');
  });
  it('lists a note after fixes and deliberate ones, saying nothing fails', () => {
    const r = rows(
      [finding('b', 'note'), finding('a', 'deliberate', 'x'), finding('a', 'fix')],
      build,
      mock,
      10,
    );
    expect(r.map((x) => x.mark)).toEqual(['fix', 'deliberate', 'note', 'matched']);
    expect(r[2].detail).toBe('A note: nothing fails.');
    expect(r[3].title).toBe('8 other checks matched');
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
