// The copy lint runs inside `lint`, on a build and on a mock, and is one of the checks a page lists.
import { describe, expect, it } from 'vitest';
import { CHECK_OF, checksOf, lint } from './rules.ts';
import type { Item, Screen } from './types.ts';

const button = (label: string): Item => ({
  id: 'b',
  key: 'b',
  label: `"${label}"`,
  kind: 'control',
  box: { x: 16, y: 100, w: 120, h: 44 },
});
const screen = (label: string): Screen => ({ width: 402, height: 800, items: [button(label)] });
const copyOf = (s: Screen, side: 'mock' | 'build') =>
  lint(s, undefined, side).filter((f) => f.rule === 'copy');

describe('the copy lint inside lint', () => {
  it('flags a vague label on a build, and passes a clear verb', () => {
    expect(copyOf(screen('Submit'), 'build')).toHaveLength(1);
    expect(copyOf(screen('Save'), 'build')).toEqual([]);
  });

  it('flags it on a mock too, marked as the mock', () => {
    const found = copyOf(screen('Click here'), 'mock');
    expect(found).toHaveLength(1);
    expect(found[0].side).toBe('mock');
  });

  it('is listed as the Copy check, counting the controls it read', () => {
    expect(CHECK_OF.copy).toBe('Copy');
    const copy = checksOf(screen('Save')).find((c) => c.label === 'Copy');
    expect(copy?.n).toBe(1);
    expect(copy?.steps.length).toBeGreaterThan(0);
  });
});
