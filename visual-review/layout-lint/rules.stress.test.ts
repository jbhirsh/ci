// What a harder condition breaks (ci#317): the readability rules run on the screen measured under
// it, and each finding says which condition it was.
import { describe, expect, it } from 'vitest';
import { findingsOf, stressFindings } from './rules.ts';
import type { Item, Screen } from './types.ts';

const clipped = (id: string): Item => ({
  id,
  label: id,
  kind: 'text',
  box: { x: 0, y: 0, w: 50, h: 20 },
  clipped: true,
});
const screen = (items: Item[]): Screen => ({ width: 320, height: 600, items });

describe('stressFindings', () => {
  it('says nothing when nothing was measured under a condition', () => {
    expect(stressFindings([])).toEqual([]);
    expect(stressFindings([{ condition: 'text at 200%', build: screen([]) }])).toEqual([]);
  });

  it('names the condition in each finding, and keeps it off the plain picture', () => {
    const found = stressFindings([{ condition: 'text at 200%', build: screen([clipped('t')]) }]);
    expect(found).toHaveLength(1);
    expect(found[0]).toMatchObject({ rule: 'stress', side: 'build', item: 't' });
    expect(found[0].title).toMatch(/^text at 200%: /);
    // the item sits where the stressed layout put it, not on the picture the page shows
    expect(found[0].at).toBeUndefined();
  });

  it('holds the mock to the same, on its own side', () => {
    const found = stressFindings([
      { condition: 'a 320px screen', build: screen([]), mock: screen([clipped('m')]) },
    ]);
    expect(found.map((f) => [f.side, f.item])).toEqual([['mock', 'm']]);
  });
});

describe('findingsOf with stressed screens', () => {
  const build = screen([]);
  it('adds what each condition broke, and nothing when no condition was measured', () => {
    const stress = [{ condition: 'text at 200%' as const, build: screen([clipped('t')]) }];
    expect(
      findingsOf(build, undefined, undefined, false, undefined, stress).map((f) => f.rule),
    ).toContain('stress');
    expect(
      findingsOf(build, undefined, undefined, false, undefined, undefined).map((f) => f.rule),
    ).not.toContain('stress');
    expect(
      findingsOf(build, undefined, undefined, false, undefined, []).map((f) => f.rule),
    ).not.toContain('stress');
  });
});
