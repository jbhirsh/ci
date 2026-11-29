import fc from 'fast-check';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { parseNodeSettings, parseSettings } from './settings.ts';
import type { NodeSettings, ProbeSettings } from './settings.ts';

const KEYS = [
  'pages',
  'requests',
  'reads',
  'previewSafe',
  'cold',
  'repeats',
  'hosts',
  'headers',
  'timeout',
  'coldFirst',
];

// Any JSON, and JSON shaped like the settings with any values in each key.
const settingsish = fc.oneof(
  fc.jsonValue(),
  fc.dictionary(fc.constantFrom(...KEYS, 'other'), fc.jsonValue()),
  fc.record(
    {
      pages: fc.array(
        fc.record({
          path: fc.oneof(
            fc.constantFrom('/', '//evil.example/', '/\\evil.example', '/a?b'),
            fc.string(),
            fc.string().map((rest) => `/${rest}`),
          ),
          expect: fc.array(fc.constantFrom('a', 'b')),
        }),
      ),
      requests: fc.array(
        fc.record(
          {
            name: fc.constantFrom('a', 'b', 'a b'),
            path: fc.constantFrom('/x', 'x', '/x?y'),
            method: fc.constantFrom('GET', 'post', 'POST'),
            operation: fc.constantFrom('Games', '1', ''),
          },
          { requiredKeys: ['name', 'path'] },
        ),
      ),
      repeats: fc.oneof(fc.integer({ min: -2, max: 25 }), fc.double()),
      timeout: fc.double(),
      hosts: fc.array(fc.oneof(fc.domain(), fc.string())),
      headers: fc.dictionary(fc.string(), fc.string()),
      coldFirst: fc.oneof(fc.constantFrom('a', 'b', 'c'), fc.jsonValue()),
    },
    { requiredKeys: [] },
  ),
);

describe('parseSettings, for any JSON value', () => {
  it('returns valid settings or throws an Error naming .github/ci.json: probe', () => {
    fc.assert(
      fc.property(settingsish, (raw) => {
        let settings: ProbeSettings;
        try {
          settings = parseSettings(raw);
        } catch (error) {
          expect(error).toBeInstanceOf(Error);
          expect((error as Error).message).toMatch(/^\.github\/ci\.json: probe[ .]/);
          return;
        }
        expect(settings.pages.length).toBeGreaterThan(0);
        expect(settings.requests.length).toBeGreaterThan(0);
        const names = settings.requests.map((r) => r.name);
        for (const page of settings.pages) {
          for (const n of page.expect) expect(names).toContain(n);
          expect(new Set(page.expect).size).toBe(page.expect.length);
          // Every page and request path stays on the deployment's origin.
          for (const p of [page.path, ...settings.requests.map((r) => r.path)]) {
            expect(new URL(p, 'https://app.example').origin).toBe('https://app.example');
          }
        }
        expect(Number.isInteger(settings.repeats)).toBe(true);
        expect(settings.repeats).toBeGreaterThanOrEqual(1);
        expect(settings.repeats).toBeLessThanOrEqual(20);
        expect(settings.timeout).toBeGreaterThan(0);
        // The request to catch cold, if any, is one the first page waits for.
        if (settings.coldFirst !== undefined) {
          expect(settings.pages[0].expect).toContain(settings.coldFirst);
        }
      }),
    );
  });
});

// BoardGames' settings, which parse, with coldFirst anything: absent, any
// JSON, a request name the first page expects, or one it doesn't.
const BOARDGAMES = {
  pages: [
    { path: '/', expect: ['Games', 'Session'] },
    { path: '/wishlist', expect: ['WishlistVotes'] },
  ],
  requests: [
    { name: 'Games', path: '/api/graphql', method: 'GET', operation: 'Games' },
    { name: 'Session', path: '/api/graphql', method: 'POST', operation: 'Session' },
    { name: 'WishlistVotes', path: '/api/graphql', method: 'POST', operation: 'WishlistVotes' },
  ],
  reads: [
    { method: 'POST', path: '/api/graphql', operation: 'Session' },
    { method: 'POST', path: '/api/graphql', operation: 'WishlistVotes' },
  ],
  hosts: ['*.vercel.app'],
  headers: { 'x-synthetic': 'probe' },
  timeout: 60,
};
const coldFirst = fc.option(
  fc.oneof(
    fc.jsonValue(),
    fc.constantFrom('Games', 'Session'),
    fc.constantFrom('WishlistVotes', 'Nope', 'games'),
  ),
  { nil: undefined },
);

describe('parseSettings, for any coldFirst on settings that parse', () => {
  it('takes it exactly when it names a request the first page expects, and reads it back', () => {
    let taken = 0;
    fc.assert(
      fc.property(coldFirst, (value) => {
        const raw = value === undefined ? BOARDGAMES : { ...BOARDGAMES, coldFirst: value };
        const valid =
          value === undefined ||
          (typeof value === 'string' &&
            BOARDGAMES.requests.some((r) => r.name === value) &&
            BOARDGAMES.pages[0].expect.includes(value));
        if (!valid) {
          expect(() => parseSettings(raw)).toThrow(/^\.github\/ci\.json: probe\.coldFirst /);
          return;
        }
        const settings = parseSettings(raw);
        expect(settings.coldFirst).toBe(value);
        if (value !== undefined) taken += 1;
      }),
      { numRuns: 300 },
    );
    // The valid branch, with a request named, is reached.
    expect(taken).toBeGreaterThan(0);
  });
});

// Any JSON, and JSON shaped like the node settings, each key often a
// valid value, so the valid branch is reached too.
const segment = fc.oneof(fc.constantFrom('.', '..', '', 'api', '.vercel', 'a b'), fc.string());
const sometimes = <T, U>(valid: fc.Arbitrary<T>, other: fc.Arbitrary<U>) =>
  fc.oneof({ arbitrary: valid, weight: 4 }, { arbitrary: other, weight: 1 });
const nodeish = fc.oneof(
  fc.jsonValue(),
  fc.dictionary(
    fc.constantFrom('entry', 'request', 'env', 'cold', 'timeout', 'other'),
    fc.jsonValue(),
  ),
  fc.record(
    {
      entry: sometimes(
        fc
          .array(fc.constantFrom('api', '.vercel', 'graphql.js', 'a.b'), {
            minLength: 1,
            maxLength: 5,
          })
          .map((parts) => parts.join('/')),
        fc.oneof(
          fc.array(segment, { minLength: 1, maxLength: 5 }).map((parts) => parts.join('/')),
          fc.array(segment, { minLength: 1, maxLength: 3 }).map((parts) => `/${parts.join('/')}`),
          fc.string(),
        ),
      ),
      request: sometimes(
        fc.record(
          {
            name: sometimes(
              fc.constantFrom('Games', 'a-1'),
              fc.oneof(fc.constantFrom('a b', ''), fc.string()),
            ),
            path: sometimes(
              fc.oneof(
                fc.constantFrom('/', '/api/graphql?operationName=Games'),
                fc.string().map((rest) => `/${rest}`),
              ),
              fc.oneof(fc.constantFrom('//evil.example/', '/a#b'), fc.string()),
            ),
            headers: sometimes(
              fc.dictionary(
                fc.constantFrom('x-a', 'x-graphql-yoga-csrf'),
                fc.constantFrom('1', 'v'),
              ),
              fc.oneof(fc.dictionary(fc.string(), fc.string()), fc.jsonValue()),
            ),
          },
          { requiredKeys: ['name', 'path'] },
        ),
        fc.jsonValue(),
      ),
      env: sometimes(
        fc.array(fc.constantFrom('DEV_DB_PATH', 'A_1')),
        fc.oneof(
          fc.array(
            fc.oneof(
              fc.constantFrom('NODE_COMPILE_CACHE', 'NODE_OPTIONS', 'A=B', 'DEV_DB_PATH'),
              fc.string(),
            ),
          ),
          fc.jsonValue(),
        ),
      ),
      cold: sometimes(
        fc.constantFrom('cold', 'first-use'),
        fc.oneof(fc.constant('a b'), fc.jsonValue()),
      ),
      timeout: sometimes(
        fc.double({ min: 0.1, max: 600, noNaN: true }),
        fc.oneof(fc.double(), fc.jsonValue()),
      ),
    },
    { requiredKeys: [] },
  ),
);

describe('parseNodeSettings, for any JSON value', () => {
  it('returns settings that read back what was given, or throws an Error naming probe-node', () => {
    let parsed = 0;
    fc.assert(
      fc.property(nodeish, (raw) => {
        let settings: NodeSettings;
        try {
          settings = parseNodeSettings(raw);
        } catch (error) {
          expect(error).toBeInstanceOf(Error);
          expect((error as Error).message).toMatch(/^\.github\/ci\.json: probe-node[ .]/);
          return;
        }
        parsed += 1;
        const given = raw as Record<string, Record<string, unknown>>;
        // The entry, the request and the env names read back as given.
        expect(settings.entry).toBe(given.entry);
        expect(settings.request.name).toBe(given.request.name);
        expect(settings.request.path).toBe(given.request.path);
        expect(settings.request.headers).toEqual(given.request.headers ?? {});
        expect(settings.env).toEqual(given.env ?? []);
        // The entry stays inside the checkout, and the request on the server.
        expect(path.posix.normalize(settings.entry)).toBe(settings.entry);
        expect(path.posix.isAbsolute(settings.entry)).toBe(false);
        expect(settings.entry.split('/')).not.toContain('..');
        expect(new URL(settings.request.path, 'http://127.0.0.1:1').origin).toBe(
          'http://127.0.0.1:1',
        );
        expect(settings.env).not.toContain('NODE_COMPILE_CACHE');
        expect(settings.env).not.toContain('NODE_OPTIONS');
        for (const name of settings.env) expect(name).toMatch(/^[A-Za-z_][A-Za-z0-9_]*$/);
        expect(settings.timeout).toBeGreaterThan(0);
      }),
      { numRuns: 500 },
    );
    expect(parsed).toBeGreaterThan(0);
  });
});
