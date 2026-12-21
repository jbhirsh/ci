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

  it('leaves out what the page already showed as it stood, on the build alone, and keeps what the condition broke', () => {
    const before = screen([clipped('old')]);
    const found = stressFindings([
      {
        condition: 'text at 200%',
        build: screen([clipped('old'), clipped('new')]),
        mock: screen([clipped('old')]),
        before,
      },
    ]);
    expect(found.map((f) => [f.side, f.item])).toEqual([
      ['build', 'new'],
      ['mock', 'old'],
    ]);
    // with nothing measured as it stood, everything counts
    expect(
      stressFindings([{ condition: 'text at 200%', build: screen([clipped('old')]) }]),
    ).toHaveLength(1);
  });

  it('adds a thin column beside a button only under the two longer-text conditions', () => {
    const thin: Item[] = [
      {
        id: 'words',
        label: 'words',
        kind: 'text',
        parent: 'row',
        font: { size: 14, weight: 400, family: 'x' },
        box: { x: 16, y: 0, w: 120, h: 80 },
      },
      {
        id: 'go',
        label: 'go',
        kind: 'control',
        parent: 'row',
        box: { x: 150, y: 0, w: 80, h: 32 },
      },
    ];
    const under = (condition: string) =>
      stressFindings([{ condition, build: screen(thin) }]).map((f) => f.item);
    expect(under('text twice as long')).toEqual(['words']);
    expect(under('a long name')).toEqual(['words']);
    expect(under('text at 200%')).toEqual([]);
    expect(under('a 320px screen')).toEqual([]);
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
