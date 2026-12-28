import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Change } from './compare.ts';
import type { Line } from './table.ts';

// Loaded afresh for each test, or Stryker would miss changes to its constants.
let lines: (typeof import('./table.ts'))['lines'];
let screenOf: (typeof import('./table.ts'))['screenOf'];
let view: (typeof import('./table.ts'))['view'];
beforeEach(async () => {
  vi.resetModules();
  ({ lines, screenOf, view } = await import('./table.ts'));
});

const change = (file: string, ratio = 0.5): Change => ({
  file,
  kind: 'changed',
  ratio,
  after: 'h',
});
const row = (state: string | undefined, label = 'x'): Line => ({
  label,
  width: 1,
  state,
  size: 'phone',
  change: change('a.png'),
});

describe('lines: the order of rows that change as much', () => {
  it('puts them by label, whatever order the changes came in', () => {
    const files = ['c.png', 'a.png', 'b.png'];
    for (const order of [files, [...files].reverse(), ['b.png', 'c.png', 'a.png']]) {
      expect(
        lines(
          order.map((f) => change(f)),
          [],
        ).map((l) => l.label),
      ).toEqual(['a.png', 'b.png', 'c.png']);
    }
  });

  it('puts the larger change before the smaller, then the label', () => {
    const out = lines([change('a.png', 0.1), change('c.png', 0.5), change('b.png', 0.5)], []);
    expect(out.map((l) => l.label)).toEqual(['b.png', 'c.png', 'a.png']);
  });
});

describe('screenOf: the theme only at the end of a state', () => {
  it('takes -dark and -light off the end, in any case, and nothing else', () => {
    expect(screenOf(row('picker-dark'))).toBe('picker');
    expect(screenOf(row('picker-LIGHT'))).toBe('picker');
    expect(screenOf(row('my-dark-room'))).toBe('my-dark-room');
    expect(screenOf(row('picker-dark-x'))).toBe('picker-dark-x');
    expect(screenOf(row(undefined, 'dir/a-dark.png'))).toBe('dir/a-dark.png');
  });
});

describe('view: words, not parts of words', () => {
  it('reads a theme or size only as a whole word of the state or column', () => {
    const v = (state: string, size: string) => view({ ...row(state), size });
    expect(v('darkroom', 'phone').dark).toBe(false);
    expect(v('a--dark--b', 'phone').dark).toBe(true);
    expect(v('a', 'dark mode').dark).toBe(true);
    expect(v('a', 'phones').size).toBe('other');
    expect(v('a', 'big__desktop').size).toBe('desktop');
    expect(v('mobile-nav', 'tablet').size).toBe('other');
  });
});
