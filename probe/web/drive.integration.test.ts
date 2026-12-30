// drive.ts in real WebKit against local servers: preview-like protected, and fake Sentry ingest
// (cookies per host). Redirects between them would expose a secret that followed. Waits only on
// events. CI installs WebKit; cloud sessions have only Chromium.

import { existsSync } from 'node:fs';
import { createServer } from 'node:http';
import { webkit } from 'playwright';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { parseSettings } from '../settings.ts';
import { drive } from './drive.ts';
import type { IncomingHttpHeaders, RequestListener, Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { Browser } from 'playwright';

interface Hit {
  url: string;
  method: string;
  headers: IncomingHttpHeaders;
}

interface Listening {
  server: Server;
  port: number;
}

/**
 * Starts a server on a free port, resolved once it's listening, on the
 * interface `host`, or every one when absent.
 */
function listen(listener: RequestListener, host?: string): Promise<Listening> {
  const server = createServer(listener);
  return new Promise((resolve) => {
    const done = () => {
      const address = server.address() as AddressInfo;
      resolve({ server, port: address.port });
    };
    if (host) server.listen(0, host, done);
    else server.listen(0, done);
  });
}

const SECRET = 's3cret';
const BYPASS = 'x-vercel-protection-bypass';
const COOKIE = '_vercel_jwt=ok';
const runs = Boolean(process.env.CI) || existsSync(webkit.executablePath());

/**
 * A WebKit that gives `drive` one context and page, as a page costs about 100 ms. Closing the context
 * empties it (drive.test.ts checks each load asks for its own). It has loaded `ready` already: a
 * first load is slow.
 */
async function launched(ready: string): Promise<Browser> {
  const browser = await webkit.launch();
  const options = { serviceWorkers: 'block' } as const;
  const context = await browser.newContext(options);
  const page = await context.newPage();
  await page.goto(ready);
  context.newPage = () => Promise.resolve(page);
  context.close = async () => {
    context.removeAllListeners();
    page.removeAllListeners();
    await context.unrouteAll({ behavior: 'ignoreErrors' });
    await context.clearCookies();
    await page.goto('about:blank');
  };
  browser.newContext = (asked) => {
    expect(asked).toEqual(options);
    return Promise.resolve(context);
  };
  return browser;
}

describe.skipIf(!runs)('drive, in WebKit', () => {
  const deployment: Hit[] = [];
  const ingest: Hit[] = [];
  let app: Listening;
  let other: Listening;
  let browser: Browser;
  let served = false;
  const origin = () => `http://127.0.0.1:${app.port}`;
  const otherOrigin = () => `http://localhost:${other.port}`;

  /** The page's script asking for the games. */
  const games = `fetch('/api/graphql?operationName=Games&query=' + encodeURIComponent('query Games { games }'));`;

  beforeAll(async () => {
    other = await listen((req, res) => {
      ingest.push({ url: req.url ?? '', method: req.method ?? '', headers: req.headers });
      if (req.url === '/hop') res.writeHead(302, { location: `${origin()}/plain` }).end();
      else res.writeHead(204, { 'access-control-allow-origin': '*' }).end();
    });
    app = await listen((req, res) => {
      const url = new URL(req.url ?? '/', 'http://x');
      deployment.push({ url: url.pathname, method: req.method ?? '', headers: req.headers });
      if (req.headers[BYPASS] === SECRET && req.headers['x-vercel-set-bypass-cookie'] === 'true') {
        // As Vercel does: the cookie on a redirect back to the page.
        res
          .writeHead(307, {
            location: '/',
            'set-cookie': `${COOKIE}; Path=/; HttpOnly; SameSite=Lax`,
          })
          .end();
        return;
      }
      if (!(req.headers.cookie ?? '').split('; ').includes(COOKIE)) {
        res.writeHead(401).end();
        return;
      }
      if (url.pathname === '/go') {
        res.writeHead(302, { location: `${otherOrigin()}/hop` }).end();
      } else if (url.pathname === '/api/redirect') {
        res.writeHead(302, { location: `${otherOrigin()}/leak` }).end();
      } else if (url.pathname === '/') {
        res.writeHead(200, { 'content-type': 'text/html' }).end(`<!doctype html>
<script>
  (async () => {
    // Together, then the games once every one has ended: the driver leaves when it has those. The
    // two writes go in order, as the notes list them.
    const write = (to) => fetch(to, { method: 'POST', body: '{}', mode: 'no-cors' }).catch(() => {});
    await Promise.allSettled([
      write('${otherOrigin()}/api/1/envelope/').then(() => write('/_vercel/insights/view')),
      fetch('${otherOrigin()}/pixel', { mode: 'no-cors' }),
      fetch('/api/redirect', { mode: 'no-cors' }),
      navigator.serviceWorker?.register('/sw.js'),
    ]);
    ${games}
  })();
</script>`);
      } else if (url.pathname === '/plain') {
        res.writeHead(200, { 'content-type': 'text/html' }).end(`<!doctype html><script>${games}</script>`);
      } else if (url.pathname === '/api/graphql') {
        const timing = served
          ? 'total;dur=2.5'
          : 'cold, loaded;dur=30, field.games;dur=1.5;desc="Query.games";calls=1, total;dur=4';
        served = true;
        res.writeHead(200, { 'content-type': 'application/json', 'server-timing': timing });
        res.end('{"data":{"games":[]}}');
      } else if (url.pathname === '/sw.js') {
        res.writeHead(200, { 'content-type': 'text/javascript' }).end('');
      } else {
        res.writeHead(404).end();
      }
    }, '127.0.0.1');
    browser = await launched(`${origin()}/ready`);
  });

  afterAll(async () => {
    await browser?.close();
    app?.server.close();
    other?.server.close();
  });

  beforeEach(() => {
    served = false;
    deployment.length = 0;
    ingest.length = 0;
  });

  /** One cold load of `path`, then `repeats` warm: drive.test.ts counts more on a fake browser. */
  const probe = (path: string, repeats = 1) =>
    drive({
      browser,
      settings: {
        ...parseSettings({
          pages: [{ path, expect: ['games'] }],
          requests: [{ name: 'games', path: '/api/graphql', operation: 'Games' }],
          timeout: 20,
          headers: { 'x-synthetic': 'probe' },
        }),
        repeats,
      },
      target: origin(),
      environment: 'production',
      secret: SECRET,
    });

  it('measures cold then warm through the bypass cookie, and times each request', async () => {
    const outcome = await probe('/plain');

    expect(outcome.problems).toEqual([]);
    expect(outcome.notes).toEqual(['cold carried by: games']);
    const rows = outcome.measurements.map((m) => `${m.start} ${m.phase}`);
    expect(rows).toEqual([
      'cold loaded',
      'cold field.games',
      'cold total',
      'cold browser',
      'warm total',
      'warm browser',
    ]);

    // request.timing() gives real numbers on a routed request.
    for (const row of outcome.measurements.filter((m) => m.phase === 'browser')) {
      expect(Number.isFinite(row.ms)).toBe(true);
      expect(row.ms).toBeGreaterThanOrEqual(0);
      expect(row.requestStartMs).toBeGreaterThanOrEqual(0);
      expect(row.responseStartMs).toBeGreaterThanOrEqual(row.requestStartMs as number);
    }
  });

  /** Checks what both servers got in `loads` loads. `elsewhere` is what the second got in each. */
  function expectKept(loads: number, elsewhere: string[]) {
    // The secret went only in each load's cookie request; the browser
    // got in by the cookie, with the app's headers.
    const setups = deployment.filter((hit) => hit.headers[BYPASS] !== undefined);
    expect(setups).toHaveLength(loads);
    const own = deployment.filter((hit) => hit.headers[BYPASS] === undefined);
    expect(own.filter((hit) => hit.url === '/api/graphql')).toHaveLength(loads);
    for (const hit of own) {
      expect(hit.headers.cookie).toContain(COOKIE);
      expect(hit.headers['x-synthetic']).toBe('probe');
    }

    // The second origin never saw secret, cookie or the tried write. App headers reach it only by
    // following a redirect, as Playwright carries them (drive.ts).
    expect(ingest.map((hit) => `${hit.method} ${hit.url}`).sort()).toEqual(
      elsewhere.flatMap((hit) => Array.from({ length: loads }, () => hit)),
    );
    for (const hit of ingest) {
      expect(hit.headers).not.toHaveProperty(BYPASS);
      expect(hit.headers.cookie ?? '').not.toContain(COOKIE);
      if (hit.url === '/pixel') expect(hit.headers).not.toHaveProperty('x-synthetic');
    }
  }

  it("never sends the secret with the page's requests elsewhere, aborts writes and blocks workers", async () => {
    const outcome = await probe('/');

    expect(outcome.problems).toEqual([]);
    expect(outcome.notes).toEqual([
      'cold carried by: games',
      `2 requests not sent: POST ${otherOrigin()}/api/1/envelope/, not a read`,
      '2 requests not sent: POST /_vercel/insights/view, not a read',
    ]);
    expectKept(2, ['GET /leak', 'GET /pixel']);

    // The unlisted write never left the browser, and no service worker's
    // script was fetched (with serviceWorkers 'allow' it is).
    expect(deployment.map((hit) => hit.url)).not.toContain('/_vercel/insights/view');
    expect(deployment.map((hit) => hit.url)).not.toContain('/sw.js');
  });

  // One load: WebKit starts a new process each time a page leads to another host, about 75 ms.
  it('never sends the secret elsewhere when the page itself leads there and back', async () => {
    const outcome = await probe('/go', 0);
    expect(outcome.problems).toEqual([]);
    expect(outcome.notes).toEqual(['cold carried by: games']);
    expectKept(1, ['GET /hop']);
  });
});

// WebKit coldFirst: an unlisted call beside games; server marks first (`each`: per path) cold.
// Connections race. The control is `gated`, holding games until the other arrives. Gating coldFirst
// would deadlock.
describe.skipIf(!runs)('drive, in WebKit, with coldFirst', () => {
  let arrived: string[] = [];
  let served: string[] = [];
  let mark: 'first' | 'each' = 'first';
  let gated = false;
  let parked: (() => void)[] = [];
  let app: Listening;
  let browser: Browser;
  const origin = () => `http://127.0.0.1:${app.port}`;

  beforeAll(async () => {
    app = await listen((req, res) => {
      const url = new URL(req.url ?? '/', 'http://x');
      if (url.pathname === '/') {
        res.writeHead(200, { 'content-type': 'text/html' }).end(`<!doctype html>
<script>
  fetch('/api/other');
  fetch('/api/graphql?operationName=Games&query=' + encodeURIComponent('query Games { games }'));
</script>`);
        return;
      }
      arrived.push(url.pathname);
      const serve = () => {
        const cold = mark === 'first' ? served.length === 0 : !served.includes(url.pathname);
        served.push(url.pathname);
        res.writeHead(200, {
          'content-type': 'application/json',
          'server-timing': cold ? 'cold, total;dur=40' : 'total;dur=2',
        });
        res.end('{}');
      };
      if (gated && url.pathname === '/api/graphql' && !arrived.includes('/api/other')) {
        parked.push(serve);
        return;
      }
      serve();
      if (url.pathname === '/api/other') {
        for (const waiting of parked) waiting();
        parked = [];
      }
    }, '127.0.0.1');
    browser = await launched(`${origin()}/ready`);
  });

  afterAll(async () => {
    await browser?.close();
    app?.server.close();
  });

  async function probe(coldFirst: boolean, marking: typeof mark) {
    arrived = [];
    served = [];
    parked = [];
    mark = marking;
    gated = !coldFirst;
    const settings = parseSettings({
      pages: [{ path: '/', expect: ['games', 'other'] }],
      requests: [
        { name: 'games', path: '/api/graphql', operation: 'Games' },
        { name: 'other', path: '/api/other' },
      ],
      repeats: 1,
      timeout: 20,
      ...(coldFirst ? { coldFirst: 'games' } : {}),
    });
    const outcome = await drive({
      browser,
      settings,
      target: origin(),
      environment: 'production',
      secret: '',
    });
    const cold = outcome.measurements.filter((m) => m.start === 'cold');
    return { outcome, cold: cold.map((m) => `${m.name} ${m.phase}`) };
  }

  it('sends the named request first, so it is the cold one, and leaves out the held one', async () => {
    const { outcome, cold } = await probe(true, 'first');
    expect(outcome.problems).toEqual([]);
    expect(arrived.slice(0, 2)).toEqual(['/api/graphql', '/api/other']);
    expect(cold).toEqual(['games total', 'games browser']);
    expect(outcome.notes).toEqual(['cold carried by: games', "1 held until games's wait ended, left out"]);
    expect(outcome.measurements.filter((m) => m.start === 'warm').map((m) => m.name)).toEqual([
      'games',
      'games',
      'other',
      'other',
    ]);
  });

  it('without it (the control), the request the server serves first is the cold one', async () => {
    const { outcome, cold } = await probe(false, 'first');
    expect(outcome.problems).toEqual([]);
    expect(served.slice(0, 2)).toEqual(['/api/other', '/api/graphql']);
    expect(cold).toEqual(['other total', 'other browser']);
    expect(outcome.notes[0]).toBe('cold carried by: other');
  });

  it('leaves out a held request even when it comes back cold', async () => {
    const { outcome, cold } = await probe(true, 'each');
    expect(outcome.problems).toEqual([]);
    expect(outcome.notes).toEqual(['cold carried by: games, other', "1 held until games's wait ended, left out"]);
    expect(cold).toEqual(['games total', 'games browser']);
  });
});
