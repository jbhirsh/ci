import { beforeEach, describe, expect, it, vi } from 'vitest';

// Loaded afresh for each test, or Stryker would miss changes to its constants.
let parseNodeSettings: (typeof import('./settings.ts'))['parseNodeSettings'];
let parseSettings: (typeof import('./settings.ts'))['parseSettings'];
beforeEach(async () => {
  vi.resetModules();
  ({ parseNodeSettings, parseSettings } = await import('./settings.ts'));
});

const base = {
  requests: [{ name: 'a', path: '/x' }],
  pages: [{ path: '/', expect: ['a'] }],
};
const parse = (more: Record<string, unknown>) => parseSettings({ ...base, ...more });

describe('parseSettings, single values', () => {
  it('takes an HTTP method only in capitals, whole', () => {
    expect(parse({ reads: [{ method: 'POST', path: '/x' }] }).reads).toEqual([{ method: 'POST', path: '/x' }]);
    for (const method of ['getPOST', 'POSTget', 'post', '', 5]) {
      expect(() => parse({ reads: [{ method, path: '/x' }] }), String(method)).toThrow(/method must be an HTTP method/);
    }
    expect(() => parse({ reads: [{ method: 'GET', path: '/x' }] })).toThrow(/must not be GET/);
    expect(() => parse({ reads: [{ method: 'HEAD', path: '/x' }] })).toThrow(/must not be GET/);
  });

  it('takes an operation name only whole, with or without one', () => {
    expect(parse({ reads: [{ method: 'POST', path: '/x', operation: 'Do_1' }] }).reads[0]).toEqual({
      method: 'POST',
      path: '/x',
      operation: 'Do_1',
    });
    for (const operation of ['abc-d', '1a', 'a b', 5, '']) {
      expect(() => parse({ reads: [{ method: 'POST', path: '/x', operation }] })).toThrow(
        /operation must be a GraphQL operation name/,
      );
      expect(() => parseSettings({ ...base, requests: [{ name: 'a', path: '/x', operation }] })).toThrow(
        /operation must be a GraphQL operation name/,
      );
    }
  });

  it('takes a request method only in capitals', () => {
    for (const method of ['getPOST', 'POSTget']) {
      expect(() => parseSettings({ ...base, requests: [{ name: 'a', path: '/x', method }] })).toThrow(
        /method must be an HTTP method/,
      );
    }
  });

  it('takes host globs of one character or more, and only strings', () => {
    expect(parse({ hosts: ['a', '*', '*.vercel.app', 'a-b.c'] }).hosts).toEqual(['a', '*', '*.vercel.app', 'a-b.c']);
    for (const hosts of [[5], ['bad host'], ['-a'], ['a.'], 'a', [null]]) {
      expect(() => parse({ hosts }), JSON.stringify(hosts)).toThrow(/must be a list of host globs/);
    }
  });

  it('takes headers of token names and one-line string values', () => {
    expect(parse({ headers: { 'x-a': 'b c' } }).headers).toEqual({ 'x-a': 'b c' });
    for (const headers of [{ 'bad name': 'v' }, { a: 5 }, { a: 'v\nw' }, [], 'x']) {
      expect(() => parse({ headers }), JSON.stringify(headers)).toThrow(/must map header names to one-line values/);
    }
  });

  it('takes a timeout above 0 and at most 600', () => {
    expect(parse({ timeout: 600 }).timeout).toBe(600);
    expect(parse({ timeout: 0.5 }).timeout).toBe(0.5);
    expect(parse({}).timeout).toBe(90);
    for (const timeout of [NaN, Infinity, 0, -1, 601, '5', null]) {
      expect(() => parse({ timeout }), String(timeout)).toThrow(/timeout must be a number/);
    }
  });

  it('takes repeats as a whole number from 1 to 20', () => {
    expect(parse({ repeats: 20 }).repeats).toBe(20);
    expect(parse({ repeats: 1 }).repeats).toBe(1);
    for (const repeats of [0, 21, 1.5, '5', NaN, null]) {
      expect(() => parse({ repeats }), String(repeats)).toThrow(/repeats must be a whole number/);
    }
  });

  it('takes the names a page expects only from the requests', () => {
    expect(() => parse({ pages: [{ path: '/', expect: ['a', 'zz'] }] })).toThrow(/must list at least one name/);
    expect(() => parse({ pages: [{ path: '/', expect: ['zz'] }] })).toThrow(/must list at least one name/);
    expect(() => parse({ pages: [{ path: '/', expect: [5] }] })).toThrow(/must list at least one name/);
  });

  it('takes a cold-first name from the requests the first page lists', () => {
    const two = {
      requests: [
        { name: 'a', path: '/x' },
        { name: 'b', path: '/y' },
      ],
      pages: [{ path: '/', expect: ['a'] }],
    };
    expect(parseSettings({ ...two, coldFirst: 'a' }).coldFirst).toBe('a');
    for (const coldFirst of ['b', 'zz', 5]) {
      expect(() => parseSettings({ ...two, coldFirst }), String(coldFirst)).toThrow(/coldFirst/);
    }
  });
});

describe('parseNodeSettings, the entry path', () => {
  const node = (entry: unknown) => parseNodeSettings({ entry, request: { name: 'a', path: '/x' } }).entry;
  it('takes a relative path of plain segments', () => {
    for (const entry of ['a', 'a/b.js', '.hidden/a', 'a/.hidden', 'a/..b', '..a/b']) {
      expect(node(entry), entry).toBe(entry);
    }
  });
  it('refuses empty, dot and dot-dot segments, backslashes and absolute paths', () => {
    for (const entry of [
      '',
      '.',
      '..',
      './a',
      '../a',
      'a/.',
      'a/..',
      'a/./b',
      'a/../b',
      'a//b',
      '/a',
      'a/',
      'a\\b',
      'a\u0000b',
    ]) {
      expect(() => node(entry), JSON.stringify(entry)).toThrow(/entry must be a path inside/);
    }
  });
});
