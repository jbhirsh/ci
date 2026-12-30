// Web driver: loads listed pages in a given browser (WebKit or fake) and measures listed responses
// (../results.ts). Load 1 is the first visit; later loads are warm repeats. Each load also records
// the page's first contentful paint, cold for the first visit.
//
// It waits only on events, and returns problems rather than throwing. A slow number is never a
// problem.

import { PAINT, timingRows } from '../results.ts';
import { hasEntry, parseServerTiming } from '../server-timing.ts';
import { addedHeaders, findListed, isListed, operationOf, readsByMethod, sameOrigin } from '../match.ts';

import type { Seen } from '../match.ts';
import type { Measurement, Start } from '../results.ts';
import type { PageSpec, ProbeSettings, RequestSpec } from '../settings.ts';
import type { Browser, BrowserContext, Page, Request, Response, Route } from 'playwright';
import { must } from '../../lib/must.ts';

/** The requests a page's script sends: what `coldFirst` holds. */
const SCRIPT_TYPES = new Set(['fetch', 'xhr', 'eventsource']);

/** Read as it stands, never waited for: a page that has its data has painted. Text, so mutation testing can run it. */
const FIRST_PAINT = `performance.getEntriesByName('first-contentful-paint')[0]?.startTime`;

/** The header Vercel reads its Protection Bypass for Automation secret from. */
export const BYPASS_HEADER = 'x-vercel-protection-bypass';
/** The header that has Vercel answer the secret with its bypass cookie. */
export const SET_COOKIE_HEADER = 'x-vercel-set-bypass-cookie';

/**
 * Whether a bypass answer set a cookie and any redirect stays on the deployment. A refused secret
 * redirects to Vercel's sign-in elsewhere, or answers 401 or 403.
 */
function setsBypassCookie(
  response: {
    headers(): Record<string, string>;
    headersArray(): { name: string; value: string }[];
  },
  target: string,
): boolean {
  const cookie = response.headersArray().some(({ name }) => name.toLowerCase() === 'set-cookie');
  // No location reads as '', which resolves to the target itself.
  const location = response.headers()['location'] ?? '';
  let to: URL;
  try {
    to = new URL(location, target);
  } catch {
    return false;
  }
  return cookie && to.origin === new URL(target).origin;
}

export interface DriveOptions {
  browser: Pick<Browser, 'newContext'>;
  settings: ProbeSettings;
  /** The deployment's URL. */
  target: string;
  environment: 'production' | 'preview';
  /** The bypass secret, or ''. */
  secret: string;
}

export interface Outcome {
  measurements: Measurement[];
  notes: string[];
  problems: string[];
}

/** A request as match.ts reads it. */
const seenOf = (request: Request): Seen => ({
  url: request.url(),
  method: request.method(),
  body: request.postData(),
});

/**
 * A request in a note: method, path (origin too if foreign) and operation.
 */
function describe(seen: Seen, target: string): string {
  const url = new URL(seen.url);
  const where = sameOrigin(seen.url, target) ? url.pathname : `${url.origin}${url.pathname}`;
  const operation = operationOf(seen.url, seen.body);
  return `${seen.method} ${where}${operation ? ` (${operation})` : ''}`;
}

/** Whether a cache answered, rather than the app. */
function fromCache(headers: Record<string, string>): boolean {
  const age = Number(headers.age);
  return (Number.isFinite(age) && age > 0) || /^hit$/i.test(headers['x-vercel-cache'] ?? '');
}

const count = (n: number, noun: string): string => `${n} ${noun}${n === 1 ? '' : 's'}`;

/**
 * Loads every listed page, 1 + repeats times each, and measures its listed
 * requests.
 */
export async function drive({ browser, settings, target, environment, secret }: DriveOptions): Promise<Outcome> {
  const measurements: Measurement[] = [];
  const problems = new Set<string>();
  const coldBy = new Set<string>();
  const notSent = new Map<string, number>();
  let cached = 0;
  let untimed = 0;
  let leftOut = 0;
  let held = 0;
  const coldFirst = { warm: false };
  const limit = settings.timeout * 1000;
  const requests = new Map(settings.requests.map((spec) => [spec.name, spec]));
  const unlisted = environment === 'preview' ? 'not a read or preview-safe' : 'not a read';

  /** The name a request goes by: its listed name, or how it reads. */
  const nameOf = (seen: Seen): string => findListed(settings.requests, seen, target)?.name ?? describe(seen, target);

  /** Notes whether a response on the deployment carried the cold flag. */
  async function noteCold(response: Response): Promise<void> {
    const request = response.request();
    if (!sameOrigin(request.url(), target)) return;
    const headers = await response.allHeaders();
    if (fromCache(headers)) return;
    if (hasEntry(parseServerTiming(headers['server-timing'] ?? ''), settings.cold)) {
      coldBy.add(nameOf(seenOf(request)));
    }
  }

  /**
   * Turns one listed response into rows; `first` is whether this is load 1.
   */
  async function measure(spec: RequestSpec, response: Response, first: boolean): Promise<void> {
    const status = response.status();
    if (status < 200 || status > 299) {
      const hint =
        status === 401 || status === 403
          ? ': check the bypass secret (VERCEL_AUTOMATION_BYPASS_SECRET, and probe.hosts)'
          : '';
      problems.add(`${spec.name}: answered ${status}${hint}`);
      return;
    }
    const headers = await response.allHeaders();
    if (fromCache(headers)) {
      cached += 1;
      return;
    }
    const header = headers['server-timing'];
    const entries = parseServerTiming(header ?? '');
    const timed = entries.filter((entry) => entry.dur !== undefined);
    if (timed.length === 0) {
      problems.add(
        header === undefined
          ? `${spec.name}: its response has no Server-Timing header`
          : `${spec.name}: its Server-Timing has no entry with a dur`,
      );
      return;
    }
    const cold = hasEntry(entries, settings.cold);
    // On load 1 a flagless response shared a starting instance: neither cold nor warm.
    if (first && !cold) {
      leftOut += 1;
      return;
    }
    const start: Start = cold ? 'cold' : 'warm';
    measurements.push(...timingRows(spec.name, timed, start));
    const failed = await response.finished();
    const timing = response.request().timing();
    if (failed === null && timing.requestStart >= 0 && timing.responseEnd >= timing.requestStart) {
      measurements.push({
        name: spec.name,
        phase: 'browser',
        start,
        // To a microsecond: the subtraction leaves float noise (2.0949999999999998).
        ms: Math.round((timing.responseEnd - timing.requestStart) * 1000) / 1000,
        requestStartMs: timing.requestStart,
        ...(timing.responseStart >= 0 ? { responseStartMs: timing.responseStart } : {}),
      });
    } else {
      untimed += 1;
    }
  }

  /**
   * Has Vercel set its bypass cookie in the context, from one request that
   * carries the secret and follows no redirect. Whether the load can go on.
   */
  async function setBypassCookie(context: BrowserContext): Promise<boolean> {
    // Browser requests carry no secret. context.request sets Vercel's host-only cookie, never sent
    // elsewhere. route.continue headers would follow redirects. The listener misses its response,
    // hiding a function root's cold flag (BoardGames' is static).
    if (!secret) return true;
    let status: number;
    let setsCookieHere: boolean;
    try {
      const response = await context.request.get(new URL('/', target).href, {
        headers: { ...settings.headers, [BYPASS_HEADER]: secret, [SET_COOKIE_HEADER]: 'true' },
        maxRedirects: 0,
        timeout: limit,
      });
      status = response.status();
      setsCookieHere = setsBypassCookie(response, target);
      await response.dispose();
    } catch (error) {
      problems.add(`the bypass cookie's request failed: ${error instanceof Error ? error.message : String(error)}`);
      return false;
    }
    if (status >= 200 && status <= 299) return true;
    // Vercel sets the cookie with a redirect back to the deployment.
    if (status >= 300 && status <= 399 && setsCookieHere) return true;
    problems.add(
      (status >= 300 && status <= 399) || status === 401 || status === 403
        ? `the bypass secret was refused (answered ${status}): check VERCEL_AUTOMATION_BYPASS_SECRET`
        : `the bypass cookie's request to / answered ${status}`,
    );
    return false;
  }

  /** When the page first painted content: a row of the page's own, where the browser says. Read once its data is in. */
  async function measurePaint(tab: Page, page: PageSpec, first: boolean): Promise<void> {
    const ms = await tab.evaluate<number | undefined>(FIRST_PAINT).catch(() => undefined);
    if (ms === undefined) return;
    measurements.push({ name: page.path, phase: PAINT, start: first ? 'cold' : 'warm', ms });
  }

  /** One load of one page, in a fresh context. */
  async function load(page: PageSpec, first: boolean): Promise<void> {
    const url = new URL(page.path, target);
    if (url.origin !== new URL(target).origin) {
      problems.add(`${page.path}: leads to ${url.origin}, not the deployment's origin`);
      return;
    }
    // A fresh context carries no cache over. Service workers are blocked, as one answers before the
    // route sees requests.
    const context = await browser.newContext({ serviceWorkers: 'block' });
    let closing = false;
    const abortable: { spec: RequestSpec; reject: (error: Error) => void }[] = [];
    const pending: Promise<void>[] = [];
    // With coldFirst, on load 1 of page 1: the named request, those
    // held for its wait, and that end.
    const named = first && page === settings.pages[0] ? (requests.get(settings.coldFirst as string) ?? null) : null;
    const holding = new Set<Request>();
    // Whether the named wait has ended: nothing is held after (later
    // requests are measured as usual).
    let releasing = false;
    let resolveReleased = () => {};
    const released = new Promise<void>((resolve) => (resolveReleased = resolve));
    const release = () => {
      releasing = true;
      resolveReleased();
    };
    /** Named requests that have left the browser, unanswered and not failed. */
    let namedInFlight = 0;
    /** Whether a response's request, or one it was redirected from, was held. */
    const wasHeld = (request: Request | null): boolean =>
      request !== null && (holding.has(request) || wasHeld(request.redirectedFrom()));

    /** Whether a write may go out. One that may not is noted, and fails what waits on it. */
    function allowedWrite(seen: ReturnType<typeof seenOf>): boolean {
      const sent =
        findListed(settings.reads, seen, target) ??
        (environment === 'preview' ? findListed(settings.previewSafe, seen, target) : undefined);
      if (sent) return true;
      const key = describe(seen, target);
      notSent.set(key, (notSent.get(key) ?? 0) + 1);
      const where = `probe.reads${environment === 'preview' ? ', probe.previewSafe' : ''}`;
      for (const spec of settings.requests.filter((s) => isListed(s, seen, target))) {
        const message = `${spec.name}: aborted, as ${key} is ${unlisted} (${where})`;
        problems.add(message);
        for (const wait of abortable) if (wait.spec === spec) wait.reject(new Error(message));
      }
      return false;
    }

    /** coldFirst holds other scripted calls until the named wait ends (no timer), so it is served cold. */
    async function holdForColdStart(request: Request, seen: ReturnType<typeof seenOf>) {
      if (!named || releasing) return;
      if (isListed(named, seen, target)) namedInFlight += 1;
      else if (SCRIPT_TYPES.has(request.resourceType())) {
        holding.add(request);
        await released;
      }
    }

    // Every request passes here. A write goes out only if in `reads`, or `previewSafe` on preview.
    // App headers go only to the deployment's origin, and follow redirects, so never the secret.
    // Other origins' reads pass untouched.
    async function handle(route: Route, request: Request): Promise<void> {
      try {
        const seen = seenOf(request);
        if (!readsByMethod(seen.method) && !allowedWrite(seen)) return await route.abort('blockedbyclient');
        if (!sameOrigin(seen.url, target)) return await route.continue();
        await holdForColdStart(request, seen);
        await route.continue({
          headers: { ...request.headers(), ...addedHeaders(seen.url, target, settings.headers) },
        });
      } catch (error) {
        // A request still in flight as the context closes has nowhere to go.
        if (!closing) problems.add(`route: ${error instanceof Error ? error.message : String(error)}`);
      }
    }

    /** A request the page is expected to make: its response, or why none came. */
    function waitFor(tab: Page, spec: RequestSpec) {
      const aborted = new Promise<Response>((_, reject) => abortable.push({ spec, reject }));
      // A named request's network failure ends the wait, unless another is in flight (page
      // cancelled one).
      const failed = new Promise<Response>((_, reject) => {
        if (spec !== named) return;
        tab.on('requestfailed', (request) => {
          if (!isListed(spec, seenOf(request), target)) return;
          namedInFlight -= 1;
          if (namedInFlight > 0) return;
          const reason = request.failure()?.errorText ?? 'no reason given';
          reject(new Error(`${spec.name}: failed: ${reason}`));
        });
      });
      const response = tab.waitForResponse((r) => isListed(spec, seenOf(r.request()), target), {
        timeout: limit,
      });
      return Promise.race([response, aborted, failed]).then(
        (r) => ({ spec, response: r, error: null }),
        (error: unknown) => ({ spec, response: null, error }),
      );
    }

    /** Measures an expected request's response, or says why there is none. */
    async function settle({ spec, response, error }: Awaited<ReturnType<typeof waitFor>>) {
      // Held ones are left out. WebKit's timing includes the hold; a cold flag there would include
      // the named cold start. Held failures raise nothing: warm loads catch them.
      if (response && wasHeld(response.request())) return;
      if (response && spec === named) {
        const headers = await response.allHeaders();
        coldFirst.warm = !hasEntry(parseServerTiming(headers['server-timing'] ?? ''), settings.cold);
      }
      if (response) await measure(spec, response, first);
      else noResponse(spec, error);
    }

    function noResponse(spec: RequestSpec, error: unknown) {
      const message = error instanceof Error ? error.message : '';
      if (message.startsWith(`${spec.name}: failed: `)) return void problems.add(message);
      if ([...holding].some((request) => isListed(spec, seenOf(request), target))) return;
      if (!message.startsWith(`${spec.name}: aborted`)) {
        problems.add(`${spec.name}: ${page.path} never made this request within ${settings.timeout}s`);
      }
    }

    try {
      if (!(await setBypassCookie(context))) return;
      await context.route('**/*', handle);
      context.on('response', (response) => {
        pending.push(noteCold(response).catch(() => {}));
      });
      const tab = await context.newPage();
      const waits = page.expect.map((name) => waitFor(tab, must(requests.get(name))));
      if (named) void must(waits[page.expect.indexOf(named.name)]).then(release);
      try {
        await tab.goto(url.href, { waitUntil: 'load', timeout: limit });
      } catch (error) {
        problems.add(`${page.path}: didn't load: ${error instanceof Error ? error.message : String(error)}`);
        return;
      }
      // Held ones are left out. WebKit's timing includes the hold; a cold flag there would include
      // the named cold start. Held failures raise nothing: warm loads catch them.
      for (const outcome of await Promise.all(waits)) await settle(outcome);
      await Promise.all(pending);
      await measurePaint(tab, page, first);
    } finally {
      closing = true;
      held += holding.size;
      release();
      await context.close();
    }
  }

  for (const page of settings.pages) {
    for (let i = 0; i <= settings.repeats; i += 1) await load(page, i === 0);
  }

  const notes = [
    coldBy.size > 0
      ? `cold carried by: ${[...coldBy].join(', ')}`
      : `cold not seen this run: no response carried the cold flag (${settings.cold})`,
  ];
  if (coldFirst.warm) notes.push(`${settings.coldFirst} carried no cold flag on the first load`);
  if (held > 0) notes.push(`${held} held until ${settings.coldFirst}'s wait ended, left out`);
  for (const [key, n] of notSent) notes.push(`${count(n, 'request')} not sent: ${key}, ${unlisted}`);
  if (cached > 0) {
    notes.push(`${count(cached, 'cached response')} left out (Age above 0, or x-vercel-cache: HIT)`);
  }
  if (untimed > 0) notes.push(`${count(untimed, 'response')} without the browser's own timing`);
  if (leftOut > 0) {
    notes.push(`${count(leftOut, 'response')} on the first load left out: not cold, not a repeat`);
  }
  return { measurements, notes, problems: [...problems] };
}
