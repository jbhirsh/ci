import { describe, expect, it } from 'vitest';
import { parseSettings } from '../settings.ts';
import { drive } from './drive.ts';
import { testBrowser } from './test-browser.ts';
import type { Answer, Bypass, Sent } from './test-browser.ts';

const TARGET = 'https://board-games-abc.vercel.app/';
const API = `${TARGET}api/graphql`;
const GAMES = `${API}?operationName=Games&query=${encodeURIComponent('query Games { games }')}`;
const WARM = 'total;dur=34.1';
const COLD = 'cold, total;dur=900';

const settings = parseSettings({
  pages: [{ path: '/', expect: ['games'] }],
  requests: [{ name: 'games', path: '/api/graphql', operation: 'Games' }],
  repeats: 2,
  hosts: ['*.vercel.app'],
});

function run(
  {
    answer,
    bypass,
    extra = [],
  }: {
    answer?: (r: Sent & { method: string }, load: number) => Answer | undefined;
    bypass?: Bypass;
    extra?: Sent[];
  },
  options: { settings?: typeof settings } = {},
) {
  let served = false;
  const fake = testBrowser({
    bypass,
    page: () => [{ url: GAMES }, ...extra],
    answer: (request, load) => {
      const custom = answer?.(request, load);
      if (custom) return custom;
      if (request.url !== GAMES) return {};
      const cold = !served;
      served = true;
      return { headers: { 'server-timing': cold ? COLD : WARM } };
    },
  });
  return drive({
    browser: fake.browser,
    settings: options.settings ?? settings,
    target: TARGET,
    environment: 'production',
    secret: 's3cret',
  });
}

const warm = (outcome: Awaited<ReturnType<typeof run>>) =>
  outcome.measurements.filter((m) => m.start === 'warm');

describe('the bypass request, at the edges of its status', () => {
  it.each([200, 299])('goes on when it answers %d', async (status) => {
    expect((await run({ bypass: status })).problems).toEqual([]);
  });

  it.each([
    [199, "the bypass cookie's request to / answered 199"],
    [300, 'the bypass secret was refused (answered 300): check VERCEL_AUTOMATION_BYPASS_SECRET'],
    [399, 'the bypass secret was refused (answered 399): check VERCEL_AUTOMATION_BYPASS_SECRET'],
    [400, "the bypass cookie's request to / answered 400"],
    [404, "the bypass cookie's request to / answered 404"],
  ])('fails when it answers %d, with no cookie', async (status, problem) => {
    expect((await run({ bypass: status })).problems).toEqual([problem]);
  });

  it.each([300, 399])(
    'goes on when it redirects (%d) with a cookie back to the site',
    async (status) => {
      const bypass = { status, headers: { location: '/', 'set-cookie': 'a=b' } };
      expect((await run({ bypass })).problems).toEqual([]);
    },
  );

  it('refuses a status below 200 even with a cookie back to the site', async () => {
    const bypass = { status: 150, headers: { location: '/', 'set-cookie': 'a=b' } };
    expect((await run({ bypass })).problems).toEqual([
      "the bypass cookie's request to / answered 150",
    ]);
  });

  it('refuses a 400 even when it carries a cookie and a location', async () => {
    const bypass = { status: 400, headers: { location: '/', 'set-cookie': 'a=b' } };
    expect((await run({ bypass })).problems).toEqual([
      "the bypass cookie's request to / answered 400",
    ]);
  });

  it('takes a cookie with no location as set, and a cookie on a location off the site as not', async () => {
    expect(
      (await run({ bypass: { status: 307, headers: { 'set-cookie': 'a=b' } } })).problems,
    ).toEqual([]);
    expect(
      (
        await run({
          bypass: { status: 307, headers: { location: 'http://[bad', 'set-cookie': 'a=b' } },
        })
      ).problems,
    ).toEqual([
      'the bypass secret was refused (answered 307): check VERCEL_AUTOMATION_BYPASS_SECRET',
    ]);
  });
});

describe('a measured response, at the edges of its status', () => {
  it.each([
    [199, 'games: answered 199'],
    [300, 'games: answered 300'],
  ])('is a problem at %d', async (status, problem) => {
    const outcome = await run({
      answer: (r) => (r.url === GAMES ? { status, headers: { 'server-timing': WARM } } : undefined),
    });
    expect(outcome.problems).toEqual([problem]);
    expect(outcome.measurements).toEqual([]);
  });

  it('is measured at 299, and a 403 says to check the secret', async () => {
    const ok = await run({
      answer: (r, load) =>
        r.url === GAMES && load > 0
          ? { status: 299, headers: { 'server-timing': WARM } }
          : undefined,
    });
    expect(ok.problems).toEqual([]);
    expect(warm(ok).length).toBeGreaterThan(0);
    const refused = await run({
      answer: (r) => (r.url === GAMES ? { status: 403 } : undefined),
    });
    expect(refused.problems).toEqual([
      'games: answered 403: check the bypass secret (VERCEL_AUTOMATION_BYPASS_SECRET, and probe.hosts)',
    ]);
  });
});

describe('what counts as a cache answer', () => {
  const measured = async (headers: Record<string, string>) => {
    const outcome = await run({
      answer: (r, load) =>
        r.url === GAMES && load > 0
          ? { headers: { 'server-timing': WARM, ...headers } }
          : undefined,
    });
    return { rows: warm(outcome).length, notes: outcome.notes };
  };

  it.each([
    [{ age: '0' }],
    [{ age: 'Infinity' }],
    [{ age: 'soon' }],
    [{ 'x-vercel-cache': 'STALE-hit' }],
    [{ 'x-vercel-cache': 'hit-stale' }],
    [{ 'x-vercel-cache': 'MISS' }],
  ])('measures a response with %j', async (headers) => {
    const { rows, notes } = await measured(headers);
    expect(rows).toBeGreaterThan(0);
    expect(notes.some((n) => n.includes('cached'))).toBe(false);
  });

  it.each([[{ age: '1' }], [{ 'x-vercel-cache': 'hit' }], [{ 'x-vercel-cache': 'HIT' }]])(
    'leaves out a response with %j',
    async (headers) => {
      expect((await measured(headers)).rows).toBe(0);
    },
  );

  it('does not read the cold flag from a cache answer or from another origin', async () => {
    const outcome = await run({
      extra: [{ url: 'https://cdn.example/x.js' }],
      answer: (r) =>
        r.url === 'https://cdn.example/x.js'
          ? { headers: { 'server-timing': COLD, age: '' } }
          : r.url === GAMES
            ? { headers: { 'server-timing': COLD, age: '9' } }
            : undefined,
    });
    expect(outcome.notes[0]).toBe(
      'cold not seen this run: no response carried the cold flag (cold)',
    );
  });
});

describe("the browser's own timing, at its edges", () => {
  it('keeps a row whose response ended when it started, and one with no response start', async () => {
    const outcome = await run({
      answer: (r, load) =>
        r.url === GAMES && load > 0
          ? {
              headers: { 'server-timing': WARM },
              timing: { requestStart: 5, responseStart: load === 1 ? 0 : -1, responseEnd: 5 },
            }
          : undefined,
    });
    const browser = warm(outcome).filter((m) => m.phase === 'browser');
    expect(browser).toEqual([
      {
        name: 'games',
        phase: 'browser',
        start: 'warm',
        ms: 0,
        requestStartMs: 5,
        responseStartMs: 0,
      },
      { name: 'games', phase: 'browser', start: 'warm', ms: 0, requestStartMs: 5 },
    ]);
  });

  it('counts a response that ended before it started as untimed', async () => {
    const outcome = await run({
      answer: (r, load) =>
        r.url === GAMES && load > 0
          ? {
              headers: { 'server-timing': WARM },
              timing: { requestStart: 5, responseStart: 6, responseEnd: 4 },
            }
          : undefined,
    });
    expect(warm(outcome).filter((m) => m.phase === 'browser')).toEqual([]);
    expect(outcome.notes).toContain("2 responses without the browser's own timing");
  });
});

describe('coldFirst, with an unrelated request failing', () => {
  it('does not end the named request’s wait', async () => {
    const HEALTH = `${TARGET}api/health`;
    const coldFirst = parseSettings({
      pages: [{ path: '/', expect: ['games'] }],
      requests: [{ name: 'games', path: '/api/graphql', operation: 'Games' }],
      repeats: 1,
      coldFirst: 'games',
    });
    const outcome = await run(
      {
        extra: [{ url: HEALTH, fail: 'net::ERR_X' }],
        answer: (r) => (r.url === HEALTH ? {} : undefined),
      },
      { settings: coldFirst },
    );
    expect(outcome.problems).toEqual([]);
  });
});

describe('a response whose finish failed', () => {
  it('keeps its server rows, drops the browser row, and counts it untimed', async () => {
    const outcome = await run({
      answer: (r, load) =>
        r.url === GAMES && load > 0
          ? { headers: { 'server-timing': WARM }, finished: 'net::ERR_ABORTED' }
          : undefined,
    });
    expect(warm(outcome).filter((m) => m.phase === 'browser')).toEqual([]);
    expect(warm(outcome).filter((m) => m.phase === 'total')).toHaveLength(2);
    expect(outcome.notes).toContain("2 responses without the browser's own timing");
  });
});

describe('the waits a load gives its page', () => {
  it('gives the page load and each response wait the settings timeout, in milliseconds', async () => {
    const fake = testBrowser({
      page: () => [{ url: GAMES }],
      answer: () => ({ headers: { 'server-timing': WARM } }),
    });
    await drive({
      browser: fake.browser,
      settings,
      target: TARGET,
      environment: 'production',
      secret: '',
    });
    const limit = settings.timeout * 1000;
    expect(fake.timeouts).toEqual([limit, limit, limit]);
    expect(fake.gotos).toEqual(
      [0, 1, 2].map(() => ({ url: TARGET, options: { waitUntil: 'load', timeout: limit } })),
    );
  });
});

describe('the route handler failing', () => {
  const HEALTH = `${TARGET}api/health`;

  it('notes a request whose route threw, while the page is open', async () => {
    const fake = testBrowser({
      page: () => [{ url: GAMES }, { url: HEALTH }],
      answer: (r) => (r.url === GAMES ? { headers: { 'server-timing': WARM } } : {}),
      routeFails: (url) => (url === HEALTH ? 'route went wrong' : undefined),
    });
    const outcome = await drive({
      browser: fake.browser,
      settings,
      target: TARGET,
      environment: 'production',
      secret: '',
    });
    expect(outcome.problems).toEqual(['route: route went wrong']);
  });

  it('lets a request held when the page failed to load go, saying nothing of the closed context', async () => {
    const coldFirst = parseSettings({ ...settings, repeats: 1, coldFirst: 'games' });
    const fake = testBrowser({
      page: () => [{ url: HEALTH }],
      answer: () => ({}),
      gotoFailsAfterSending: 'net::ERR_FAILED',
    });
    const outcome = await drive({
      browser: fake.browser,
      settings: coldFirst,
      target: TARGET,
      environment: 'production',
      secret: '',
    });
    expect(outcome.problems).toEqual(["/: didn't load: net::ERR_FAILED"]);
    expect(fake.refused).toEqual([HEALTH]);
    expect(outcome.notes).toContain("1 held until games's wait ended, left out");
  });
});

describe('coldFirst, at the edges of what is held', () => {
  const coldFirst = parseSettings({
    pages: [{ path: '/', expect: ['games'] }],
    requests: [{ name: 'games', path: '/api/graphql', operation: 'Games' }],
    repeats: 1,
    coldFirst: 'games',
  });
  const go = (fake: ReturnType<typeof testBrowser>) =>
    drive({
      browser: fake.browser,
      settings: coldFirst,
      target: TARGET,
      environment: 'production',
      secret: '',
    });

  it('holds nothing bound for another origin', async () => {
    const fake = testBrowser({
      page: () => [{ url: 'https://cdn.example/x.js' }, { url: GAMES }],
      answer: (r) => (r.url === GAMES ? { headers: { 'server-timing': COLD } } : {}),
    });
    const outcome = await go(fake);
    expect(outcome.notes).toEqual(['cold carried by: games']);
    expect(outcome.problems).toEqual([]);
  });

  it('ends the named wait only for the named request failing, not for another that failed first', async () => {
    const fake = testBrowser({
      page: () => [
        { url: `${TARGET}api/health`, fail: 'net::ERR_X', type: 'image' },
        { url: GAMES },
      ],
      answer: (r) => (r.url === GAMES ? { headers: { 'server-timing': COLD } } : {}),
    });
    const outcome = await go(fake);
    expect(outcome.problems).toEqual([]);
    expect(outcome.notes).toEqual(['cold carried by: games']);
  });

  it('says so when the named request failed with no reason to read', async () => {
    const fake = testBrowser({
      page: () => [{ url: GAMES, fail: null }],
      answer: () => ({}),
    });
    expect((await go(fake)).problems[0]).toBe('games: failed: no reason given');
  });
});
