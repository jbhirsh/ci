import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { loadNodeSettings, loadSettings, parseNodeSettings, parseSettings } from './settings.ts';

// How BoardGames might set it (ci#151's plan).
const BOARDGAMES = {
  pages: [{ path: '/', expect: ['games', 'session'] }],
  requests: [
    { name: 'games', path: '/api/graphql', operation: 'Games' },
    { name: 'session', path: '/api/graphql', method: 'POST', operation: 'Session' },
    { name: 'votes', path: '/api/graphql', method: 'POST', operation: 'WishlistVotes' },
  ],
  reads: [
    { method: 'POST', path: '/api/graphql', operation: 'Session' },
    { method: 'POST', path: '/api/graphql', operation: 'WishlistVotes' },
  ],
  hosts: ['*.vercel.app'],
  headers: { 'x-synthetic': 'probe' },
};

const minimal = {
  pages: [{ path: '/', expect: ['games'] }],
  requests: [{ name: 'games', path: '/api/graphql' }],
};

describe('parseSettings', () => {
  it("reads BoardGames' settings, with the defaults for the rest", () => {
    expect(parseSettings(BOARDGAMES)).toEqual({
      ...BOARDGAMES,
      previewSafe: [],
      cold: 'cold',
      repeats: 5,
      timeout: 90,
    });
  });

  it('defaults everything but the pages and the requests', () => {
    expect(parseSettings(minimal)).toEqual({
      ...minimal,
      reads: [],
      previewSafe: [],
      cold: 'cold',
      repeats: 5,
      hosts: [],
      headers: {},
      timeout: 90,
    });
    expect(
      parseSettings({
        ...minimal,
        previewSafe: [{ method: 'POST', path: '/api/graphql', operation: 'Vote' }],
        cold: 'first-use',
        repeats: 20,
        timeout: 0.5,
        coldFirst: 'games',
      }),
    ).toMatchObject({
      coldFirst: 'games',
      previewSafe: [{ method: 'POST', path: '/api/graphql', operation: 'Vote' }],
      cold: 'first-use',
      repeats: 20,
      timeout: 0.5,
    });
  });

  it('names no request to catch cold by default, and takes one the first page expects', () => {
    expect(parseSettings(BOARDGAMES)).not.toHaveProperty('coldFirst');
    expect(parseSettings({ ...BOARDGAMES, coldFirst: 'games' }).coldFirst).toBe('games');
  });

  it.each([
    [null, 'probe must be an object'],
    [{ ...minimal, retries: 2 }, 'probe has "retries", which isn\'t one of'],
    [{ ...minimal, pages: [] }, 'probe.pages must be a list of at least one'],
    [{ ...minimal, pages: ['/'] }, 'probe.pages[0] must be an object'],
    [{ ...minimal, pages: [{ path: 'home', expect: ['games'] }] }, 'probe.pages[0].path must be'],
    [
      { ...minimal, pages: [{ path: '//evil.example/', expect: ['games'] }] },
      'probe.pages[0].path',
    ],
    [
      { ...minimal, pages: [{ path: '/\\evil.example', expect: ['games'] }] },
      'probe.pages[0].path',
    ],
    [{ ...minimal, pages: [{ path: '/?x=1', expect: ['games'] }] }, 'probe.pages[0].path'],
    [
      { ...minimal, pages: [{ path: '/', expect: ['games', 'games'] }] },
      'probe.pages[0].expect names "games" twice',
    ],
    [{ ...minimal, requests: [{ name: 'g', path: '//evil.example/' }] }, 'probe.requests[0].path'],
    [{ ...minimal, pages: [{ path: '/', expect: ['nope'] }] }, 'probe.pages[0].expect must list'],
    [{ ...minimal, pages: [{ path: '/', expect: [] }] }, 'probe.pages[0].expect must list'],
    [{ ...minimal, pages: [{ path: '/', expect: ['games'], x: 1 }] }, 'probe.pages[0] has "x"'],
    [{ ...minimal, requests: undefined }, 'probe.requests must be a list'],
    [{ ...minimal, requests: [{ name: 'a b', path: '/' }] }, 'probe.requests[0].name must be'],
    [{ ...minimal, requests: [{ name: 'g', path: '/x?y' }] }, 'probe.requests[0].path must be'],
    [
      { ...minimal, requests: [{ name: 'g', path: '/', method: 'get' }] },
      'probe.requests[0].method',
    ],
    [
      { ...minimal, requests: [{ name: 'g', path: '/', operation: '1x' }] },
      'probe.requests[0].operation',
    ],
    [
      { ...minimal, requests: [minimal.requests[0], minimal.requests[0]] },
      'probe.requests names "games" twice',
    ],
    [{ ...minimal, reads: {} }, 'probe.reads must be a list'],
    [
      { ...minimal, reads: [{ method: 'GET', path: '/' }] },
      'probe.reads[0].method must not be GET',
    ],
    [{ ...minimal, reads: [{ path: '/' }] }, 'probe.reads[0].method must be'],
    [
      { ...minimal, previewSafe: [{ method: 'POST', path: '/', operation: '' }] },
      'probe.previewSafe[0].operation',
    ],
    [{ ...minimal, cold: 'a b' }, 'probe.cold must be'],
    [{ ...minimal, repeats: 0 }, 'probe.repeats must be a whole number from 1 to 20'],
    [{ ...minimal, repeats: 2.5 }, 'probe.repeats'],
    [{ ...minimal, repeats: 21 }, 'probe.repeats'],
    [{ ...minimal, hosts: '*.vercel.app' }, 'probe.hosts must be a list of host globs'],
    [{ ...minimal, hosts: ['https://x.app'] }, 'probe.hosts'],
    [{ ...minimal, headers: { 'x-a': 'one\ntwo' } }, 'probe.headers must map'],
    [{ ...minimal, headers: { 'x a': 'v' } }, 'probe.headers'],
    [{ ...minimal, timeout: 0 }, 'probe.timeout must be a number of seconds'],
    [{ ...minimal, timeout: 601 }, 'probe.timeout'],
    [{ ...minimal, coldFirst: 'nope' }, 'probe.coldFirst must be a name from probe.requests'],
    [{ ...minimal, coldFirst: 1 }, 'probe.coldFirst must be a name'],
    [
      {
        ...BOARDGAMES,
        pages: [BOARDGAMES.pages[0], { path: '/wishlist', expect: ['votes'] }],
        coldFirst: 'votes',
      },
      'probe.coldFirst must be a request probe.pages[0].expect lists',
    ],
  ])('refuses %j, naming the setting', (raw, message) => {
    expect(() => parseSettings(raw)).toThrow(`.github/ci.json: ${message}`);
  });
});

describe('loadSettings', () => {
  function app(ciJson: string | undefined) {
    const root = mkdtempSync(path.join(tmpdir(), 'probe-settings-'));
    if (ciJson !== undefined) {
      mkdirSync(path.join(root, '.github'));
      writeFileSync(path.join(root, '.github', 'ci.json'), ciJson);
    }
    return root;
  }
  it('is null with no probe key, or no file', () => {
    expect(loadSettings(app('{"gif": {}}'))).toBe(null);
    expect(loadSettings(app(undefined))).toBe(null);
  });
  it("reads the app's probe key", () => {
    expect(loadSettings(app(JSON.stringify({ probe: minimal })))?.requests).toEqual(
      minimal.requests,
    );
    expect(() => loadSettings(app('{"probe": {}}'))).toThrow('probe.requests');
  });
});

// How BoardGames sets it (BoardGames#368's plan).
const NODE = {
  entry: '.vercel/output/functions/api/graphql.func/api/graphql.js',
  request: {
    name: 'Games',
    path: '/api/graphql?operationName=Games&query=query%20Games%7Bgames%7Bid%7D%7D',
    headers: { 'x-graphql-yoga-csrf': '1' },
  },
  env: ['DEV_DB_PATH'],
  timeout: 60,
};

describe('parseNodeSettings', () => {
  it("reads BoardGames' settings, with the defaults for the rest", () => {
    expect(parseNodeSettings(NODE)).toEqual({ ...NODE, cold: 'cold' });
    expect(parseNodeSettings({ entry: 'api/x.mjs', request: { name: 'a', path: '/' } })).toEqual({
      entry: 'api/x.mjs',
      request: { name: 'a', path: '/', headers: {} },
      env: [],
      cold: 'cold',
      timeout: 90,
    });
    expect(parseNodeSettings({ ...NODE, cold: 'first-use' }).cold).toBe('first-use');
  });

  it('takes a dot-led file name or folder as a path, never `.` or `..` alone', () => {
    expect(parseNodeSettings({ ...NODE, entry: '.vercel/.hidden/x.js' }).entry).toBe(
      '.vercel/.hidden/x.js',
    );
    expect(parseNodeSettings({ ...NODE, entry: 'a/..b' }).entry).toBe('a/..b');
    expect(() => parseNodeSettings({ ...NODE, entry: 'a/.' })).toThrow('probe-node.entry');
    expect(() => parseNodeSettings({ ...NODE, entry: 'a/..' })).toThrow('probe-node.entry');
    expect(() => parseNodeSettings({ ...NODE, env: [['A']] })).toThrow(
      'probe-node.env must be a list',
    );
    expect(() => parseNodeSettings({ ...NODE, env: ['A', 1] })).toThrow(
      'probe-node.env must be a list',
    );
  });

  it.each([
    [null, 'probe-node must be an object'],
    [{ ...NODE, runs: 3 }, 'probe-node has "runs", which isn\'t one of'],
    [{ ...NODE, entry: undefined }, 'probe-node.entry must be a path inside the checkout'],
    [{ ...NODE, entry: '/abs/graphql.js' }, 'probe-node.entry'],
    [{ ...NODE, entry: '../other/graphql.js' }, 'probe-node.entry'],
    [{ ...NODE, entry: 'a/../../graphql.js' }, 'probe-node.entry'],
    [{ ...NODE, entry: 'a\\b.js' }, 'probe-node.entry'],
    [{ ...NODE, entry: 'api/' }, 'probe-node.entry'],
    [{ ...NODE, request: '/api/graphql' }, 'probe-node.request must be an object'],
    [{ ...NODE, request: { ...NODE.request, body: '' } }, 'probe-node.request has "body"'],
    [{ ...NODE, request: { ...NODE.request, name: 'a b' } }, 'probe-node.request.name must be'],
    [{ ...NODE, request: { ...NODE.request, path: 'api' } }, 'probe-node.request.path must be'],
    [{ ...NODE, request: { ...NODE.request, path: '//evil.example/' } }, 'probe-node.request.path'],
    [{ ...NODE, request: { ...NODE.request, path: '/a#b' } }, 'probe-node.request.path'],
    [
      { ...NODE, request: { ...NODE.request, headers: { a: 'b\r\nc: d' } } },
      'probe-node.request.headers must map',
    ],
    [{ ...NODE, env: 'DEV_DB_PATH' }, 'probe-node.env must be a list of environment variable'],
    [{ ...NODE, env: ['A=B'] }, 'probe-node.env must be a list'],
    [{ ...NODE, env: ['NODE_COMPILE_CACHE'] }, 'probe-node.env must not name NODE_COMPILE_CACHE'],
    [
      { ...NODE, env: ['DEV_DB_PATH', 'NODE_OPTIONS'] },
      "probe-node.env must not name NODE_OPTIONS: it can preload code or change the profiler's and the heap's flags",
    ],
    [
      { ...NODE, env: ['DEV_DB_PATH', 'A=B'] },
      'probe-node.env must be a list of environment variable',
    ],
    [{ ...NODE, cold: '' }, 'probe-node.cold must be'],
    [{ ...NODE, timeout: -1 }, 'probe-node.timeout must be a number of seconds'],
  ])('refuses %j, naming the setting', (raw, message) => {
    expect(() => parseNodeSettings(raw)).toThrow(`.github/ci.json: ${message}`);
  });
});

describe('loadNodeSettings', () => {
  it("is null with no probe-node key, and reads the app's key", () => {
    const root = mkdtempSync(path.join(tmpdir(), 'probe-node-settings-'));
    expect(loadNodeSettings(root)).toBe(null);
    mkdirSync(path.join(root, '.github'));
    writeFileSync(path.join(root, '.github', 'ci.json'), JSON.stringify({ 'probe-node': NODE }));
    expect(loadNodeSettings(root)?.entry).toBe(NODE.entry);
  });
});
