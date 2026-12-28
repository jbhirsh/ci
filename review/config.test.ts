import { describe, expect, it } from 'vitest';
import { onlyKnownKeys, stringList } from './config.ts';

describe('onlyKnownKeys', () => {
  it('names a key the tool does not read', () => {
    expect(() => onlyKnownKeys('review', { skip: [] }, ['skip'])).not.toThrow();
    expect(() => onlyKnownKeys('review', { skp: [] }, ['skip'])).toThrow('"review.skp" is not a setting (skip)');
  });
});

describe('stringList', () => {
  it('takes a list of strings, or the default', () => {
    expect(stringList('x', undefined, ['d'])).toEqual(['d']);
    expect(stringList('x', ['a', 'b'], [])).toEqual(['a', 'b']);
  });
  it('refuses anything else', () => {
    for (const bad of ['a', [1], [''], ['  '], null, {}, ['a', 1], ['a', ''], [' ', 'a']]) {
      expect(() => stringList('review.skip', bad, [])).toThrow('"review.skip" must be a list');
    }
  });
});
