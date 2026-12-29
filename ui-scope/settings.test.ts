import { describe, expect, it } from 'vitest';
import { sameScreens } from './settings.ts';

const FILE = '.github/ci.json';
const BASE = { 'visual-review': { folders: ['a'] }, probe: {}, mutation: { break: 97 } };
const edit = (after: unknown, before: unknown = BASE, file = FILE) =>
  sameScreens(
    file,
    () => JSON.stringify(before),
    () => JSON.stringify(after),
  );

describe('sameScreens', () => {
  it.each(['audit', 'autofix', 'gif', 'mutation', 'readme-screenshots', 'review', 'semgrep'])(
    'is true for an edit of %s, added or removed',
    (tool) => {
      expect(edit({ ...BASE, [tool]: { x: 1 } })).toBe(true);
      expect(edit(BASE, { ...BASE, [tool]: { x: 1 } })).toBe(true);
    },
  );

  it('is true for keys in another order, or new spacing', () => {
    expect(edit({ probe: {}, 'visual-review': { folders: ['a'] } })).toBe(true);
    expect(
      sameScreens(
        FILE,
        () => '{"a":1}',
        () => '{ "a": 1 }\n',
      ),
    ).toBe(true);
  });

  it.each([
    ['the screenshots', { ...BASE, 'visual-review': { folders: ['b'] } }],
    ['a tool it knows nothing of', { ...BASE, probe: { x: 1 } }],
    ['a new tool', { ...BASE, novel: {} }],
    ['a tool that goes', { 'visual-review': BASE['visual-review'] }],
    ['the screenshots beside a tool that takes none', { ...BASE, 'visual-review': {}, mutation: {} }],
  ])('is false for an edit of %s', (_, after) => {
    expect(edit(after)).toBe(false);
  });

  it('is false for another file, a file git has only one side of, and one that is no JSON', () => {
    expect(edit(BASE, BASE, 'package.json')).toBe(false);
    const missing = () => {
      throw new Error('no such path');
    };
    expect(sameScreens(FILE, missing, () => '{}')).toBe(false);
    expect(
      sameScreens(
        FILE,
        () => '{',
        () => '{',
      ),
    ).toBe(false);
    for (const text of ['null', '[]', '3']) {
      expect(
        sameScreens(
          FILE,
          () => text,
          () => text,
        ),
      ).toBe(false);
    }
  });
});
