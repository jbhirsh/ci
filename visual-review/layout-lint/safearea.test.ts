import { describe, expect, it } from 'vitest';
import { barFindings, checksOf } from './rules.ts';
import type { Item, Screen } from './types.ts';

const item: Item = {
  id: 'a',
  key: 'a',
  label: '"Go"',
  kind: 'control',
  box: { x: 16, y: 800, w: 100, h: 44 },
};
const bar = (clear: boolean, x = 0) => ({ box: { x, y: 780, w: 402, h: 94 }, clear });
const screen = (over: Partial<Screen> = {}): Screen => ({
  width: 402,
  height: 874,
  items: [item],
  ...over,
});

describe('barFindings', () => {
  it('fails a build bar that does not reserve the home indicator, and passes one that does', () => {
    const found = barFindings(screen({ bars: [bar(false)] }), 'build');
    expect(found).toHaveLength(1);
    expect(found[0]).toMatchObject({
      rule: 'safearea',
      severity: 'fix',
      item: 'a',
      at: { x: 0, y: 780, w: 402, h: 94 },
    });
    expect(found[0].title).toContain('34px');
    expect(barFindings(screen({ bars: [bar(true)] }), 'build')).toEqual([]);
    expect(barFindings(screen(), 'build')).toEqual([]);
  });

  it("warns, never fails, on a mock bar outside the feature's regions, which is main's own", () => {
    const inside = { name: 'bar', box: { x: 0, y: 780, w: 402, h: 94 } };
    const outside = { name: 'top', box: { x: 0, y: 0, w: 402, h: 100 } };
    const mine = barFindings(screen({ bars: [bar(false)], features: [inside] }), 'mock');
    expect(mine[0].severity).toBe('fix');
    const theirs = barFindings(screen({ bars: [bar(false)], features: [outside] }), 'mock');
    expect(theirs[0].severity).toBe('warning');
    expect(theirs[0].title).toContain("main's own");
    expect(barFindings(screen({ bars: [bar(false)] }), 'mock')[0].severity).toBe('fix');
  });

  it('judges only a phone screen: a desktop one, or a component cut from one, has no indicator', () => {
    expect(barFindings(screen({ width: 1470, bars: [bar(false)] }), 'build')).toEqual([]);
    expect(
      barFindings(screen({ width: 300, viewport: 1470, bars: [bar(false)] }), 'build'),
    ).toEqual([]);
    expect(
      barFindings(screen({ width: 300, viewport: 402, bars: [bar(false)] }), 'build'),
    ).toHaveLength(1);
  });

  it('counts each bar as a check under Accessibility', () => {
    const count = (s: Screen) => checksOf(s).find((c) => c.label === 'Accessibility')!.n;
    expect(count(screen())).toBe(0);
    expect(count(screen({ bars: [bar(false), bar(true)] }))).toBe(2);
    expect(count(screen({ axe: [], bars: [bar(true)] }))).toBe(2);
  });
});
