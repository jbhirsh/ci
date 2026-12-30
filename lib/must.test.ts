// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { must, present } from './must.ts';

describe('must', () => {
  it('gives back a value that is there, falsy ones included', () => {
    for (const value of [0, '', false, null, 'a']) expect(must(value)).toBe(value);
  });

  it('throws on undefined, naming what was missing', () => {
    expect(() => must(undefined)).toThrow('missing value');
    expect(() => must(undefined, 'the first shard')).toThrow('missing the first shard');
  });
});

describe('present', () => {
  it('gives back a value that is there, falsy ones included', () => {
    for (const value of [0, '', false, 'a']) expect(present(value)).toBe(value);
  });

  it('throws on null or undefined, naming what was missing', () => {
    expect(() => present(null)).toThrow('missing value');
    expect(() => present(undefined, 'the handle')).toThrow('missing the handle');
  });
});
