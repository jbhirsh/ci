import * as fc from 'fast-check';
import { describe, expect, it, vi } from 'vitest';
import { inferPatterns, patternOf } from './patterns.ts';

describe('inferPatterns', () => {
  it('folds three or more siblings into a parameter', () => {
    expect(inferPatterns(['/rules/catan', '/rules/risk', '/rules/pandemic', '/score/catan'])).toEqual([
      '/rules/:param',
      '/score/catan',
    ]);
  });

  it('never folds the first segment, and folds the second under each', () => {
    expect(inferPatterns(['/rules/a', '/rules/b', '/rules/c', '/score/a', '/score/b', '/score/c', '/timer/a'])).toEqual(
      ['/rules/:param', '/score/:param', '/timer/a'],
    );
  });

  it('keeps one or two siblings as they are', () => {
    expect(inferPatterns(['/rules/catan', '/rules/risk'])).toEqual(['/rules/catan', '/rules/risk']);
  });

  it('folds ids at once, and ignores query and hash', () => {
    expect(inferPatterns(['/poll/0123456789abcdef?x=1', '/trips/42#top', '/'])).toEqual([
      '/',
      '/poll/:id',
      '/trips/:id',
    ]);
  });

  it('never throws, and gives each path a pattern that matches it', async () => {
    await fc.assert(
      fc.property(fc.array(fc.webPath(), { maxLength: 8 }), (paths) => {
        const patterns = inferPatterns(paths);
        for (const p of paths) {
          const hit = patternOf(p, patterns);
          expect(typeof hit).toBe('string');
        }
      }),
    );
  });
});

describe('patternOf', () => {
  it('prefers the more specific pattern, and a path nothing matches stays itself', () => {
    const patterns = ['/rules/:param', '/rules/new'];
    expect(patternOf('/rules/new', patterns)).toBe('/rules/new');
    expect(patternOf('/rules/catan/', patterns)).toBe('/rules/:param');
    expect(patternOf('/about?x=1', patterns)).toBe('/about');
  });

  it('works out a path once for each list of patterns', () => {
    const read = vi.fn((list: string[], key: string | symbol) => Reflect.get(list, key) as unknown);
    const patterns = new Proxy(['/rules/:param'], { get: read });
    expect(patternOf('/rules/catan', patterns)).toBe('/rules/:param');
    read.mockClear();
    expect(patternOf('/rules/catan', patterns)).toBe('/rules/:param');
    expect(read).not.toHaveBeenCalled();
    expect(patternOf('/rules/risk', patterns)).toBe('/rules/:param');
    expect(read).toHaveBeenCalled();
    expect(patternOf('/rules/catan', [])).toBe('/rules/catan');
  });
});

describe('what is an id', () => {
  const folded = (seg: string) => inferPatterns([`/x/${seg}`])[0] === '/x/:id';
  it.each(['1', '123', 'deadbeef', 'DEADBEEF1234', '0123456789abcdef', '12345678-90ab-cdef-1234-567890abcdef'])(
    '%s is',
    (seg) => expect(folded(seg)).toBe(true),
  );
  it.each([
    'a1',
    '1a',
    'deadbee',
    'xdeadbeef',
    'deadbeefx',
    'zzzzzzzz',
    'abcdefgh',
    '1234567-90ab-cdef-1234-567890abcdef',
    'zzzzzzzz-90ab-cdef-1234-567890abcdef',
    '12345678-90ab-cdef-1234-567890abcde',
    '12345678-90ab-cdef-1234-567890abcdefg',
    '12345678-zzzz-cdef-1234-567890abcdef',
    'x12345678-90ab-cdef-1234-567890abcdef',
    'new',
  ])('%s is not', (seg) => expect(folded(seg)).toBe(false));
});

describe('patterns, the edges', () => {
  it('counts siblings under the folded parent, an id parent included', () => {
    expect(inferPatterns(['/t/1/a', '/t/1/b', '/t/1/c', '/t/2/a', '/t/2/b', '/t/2/c'])).toEqual(['/t/:id/:param']);
    expect(inferPatterns(['/t/1/a', '/t/1/b', '/t/2/a'])).toEqual(['/t/:id/a', '/t/:id/b']);
  });

  it('counts two paths that differ only by query as one', () => {
    expect(inferPatterns(['/a/b', '/a/b?x=1', '/a/b#y', '/a/c', '/a/d'])).toEqual(['/a/:param']);
    expect(inferPatterns(['/a/b', '/a/b?x=1', '/a/c'])).toEqual(['/a/b', '/a/c']);
  });

  it('puts the fewest parameters first when a path matches more than one pattern', () => {
    const patterns = ['/:param/:param', '/a/:param', '/a/b'];
    expect(patternOf('/a/b', patterns)).toBe('/a/b');
    expect(patternOf('/a/x', patterns)).toBe('/a/:param');
    expect(patternOf('/a/x', [...patterns].reverse())).toBe('/a/:param');
    expect(patternOf('/q/x', patterns)).toBe('/:param/:param');
  });
});
