// A stand-in Playwright browser for drive.ts's and run.ts's tests, with a made-up app. Not part of
// any tool. `goto` sends the navigation, then all the page's requests at once through the route
// handler. `fail`, `redirectTo`, `next` and `bypass` shape them.

import type { Browser } from 'playwright';

/** How the fake deployment answers the bypass request: a status, a status with headers, or an error's message. */
export type Bypass = number | string | { status: number; headers: Record<string, string> };

/** A request the page makes. */
export interface Sent {
  url: string;
  method?: string;
  body?: string | null;
  /** Its request.resourceType(): `fetch` when absent, `document` for the navigation. */
  type?: string;
  /**
   * Fails in the network once it leaves the browser, with this errorText: no
   * response. `null` fails it with no failure() to read.
   */
  fail?: string | null;
  /** The URL the deployment redirects it to: the response is that request's. */
  redirectTo?: string;
  /** The requests the page sends once this one is answered. */
  next?: Sent[];
}

/** What the made-up app answers. */
export interface Answer {
  status?: number;
  headers?: Record<string, string>;
  timing?: { requestStart: number; responseStart: number; responseEnd: number };
  /** What response.finished() says went wrong, when something did. */
  finished?: string;
}

/** A request that left the browser. */
interface Hit {
  url: string;
  method: string;
  headers: Record<string, string>;
}

interface FakeRequest {
  url: () => string;
  method: () => string;
  postData: () => string | null;
  headers: () => Record<string, string>;
  resourceType: () => string;
  failure: () => { errorText: string } | null;
  redirectedFrom: () => FakeRequest | null;
  timing: () => Record<string, number>;
}

interface FakeResponse {
  request: () => FakeRequest;
  status: () => number;
  allHeaders: () => Promise<Record<string, string>>;
  finished: () => Promise<string | null>;
}

interface FakeRoute {
  continue: (overrides?: { headers?: Record<string, string> }) => Promise<void>;
  abort: () => Promise<void>;
}

type Handler = (route: FakeRoute, request: FakeRequest) => Promise<void>;

interface Waiter {
  predicate: (response: FakeResponse) => boolean;
  resolve: (response: FakeResponse) => void;
  reject: (error: Error) => void;
}

/**
 * Yields to the next turn, no duration (unit tests may): every promise here has settled by then.
 * Not a loophole in probe/'s no-timers lint.
 */
const nextTurn = () => new Promise((resolve) => setImmediate(resolve));

// Requests answer only when released, so `answer` sees leaving order. Unanswered waitForResponse
// fails after a turn, releasing held requests. Routes don't see redirect targets.
export function testBrowser({
  page,
  answer,
  gotoFails,
  gotoFailsAfterSending,
  routeFails,
  bypass = 200,
  paint,
}: {
  page: (url: string, load: number) => Sent[];
  answer: (request: Sent & { method: string }, load: number) => Answer;
  gotoFails?: string;
  /** The page starts its requests and then fails to load, not waiting for them. */
  gotoFailsAfterSending?: string;
  /** A message for a request whose route.continue throws it, by its URL. */
  routeFails?: (url: string) => string | undefined;
  bypass?: Bypass;
  /** When each page first painted content, in ms; none where the browser reports none. */
  paint?: (load: number) => number | undefined;
}) {
  const seen: Hit[] = [];
  const aborted: string[] = [];
  const contexts: unknown[] = [];
  const setups: { url: string; options: unknown }[] = [];
  const timeouts: number[] = [];
  const gotos: { url: string; options: unknown }[] = [];
  /** Requests whose route.continue came after their context closed. */
  const refused: string[] = [];
  let loads = 0;
  let hung = 0;
  let closed = false;

  const browser = {
    close: () => {
      closed = true;

      return Promise.resolve();
    },
    newContext: (options: unknown) => {
      contexts.push(options);
      const load = loads;
      loads += 1;
      let handler: Handler | undefined;
      const listeners: ((response: FakeResponse) => void)[] = [];
      let waiters: Waiter[] = [];
      let contextClosed = false;
      /** Pages reading a response before they send what comes next. */
      let reading = 0;
      const failedListeners: ((request: FakeRequest) => void)[] = [];

      async function send(sent: Sent) {
        const method = sent.method ?? 'GET';
        const body = sent.body ?? null;
        let answered: Answer = {};
        const request: FakeRequest = {
          url: () => sent.url,
          method: () => method,
          postData: () => body,
          headers: () => ({ accept: '*/*' }),
          resourceType: () => sent.type ?? 'fetch',
          failure: () => (typeof sent.fail === 'string' ? { errorText: sent.fail } : null),
          redirectedFrom: () => null,
          timing: () => ({
            startTime: 0,
            ...(answered.timing ?? { requestStart: 1, responseStart: 5, responseEnd: 9 }),
          }),
        };
        let fate: 'sent' | 'aborted' | null = null;
        let headers = request.headers();
        const route: FakeRoute = {
          continue: (overrides) => {
            if (contextClosed) {
              refused.push(sent.url);
              return Promise.reject(new Error('Target closed'));
            }
            const failure = routeFails?.(sent.url);
            if (failure !== undefined) return Promise.reject(new Error(failure));
            fate = 'sent';
            if (overrides?.headers) headers = overrides.headers;

            return Promise.resolve();
          },
          abort: () => {
            fate = 'aborted';

            return Promise.resolve();
          },
        };
        if (!handler) throw new Error('no route handler');
        await handler(route, request);
        if (fate === 'aborted') {
          aborted.push(`${method} ${sent.url}`);
          return;
        }
        seen.push({ url: sent.url, method, headers });
        if (sent.fail !== undefined) {
          for (const listener of failedListeners) listener(request);
          return;
        }
        // A redirect is followed without the route seeing it, as in Playwright.
        const final: FakeRequest = sent.redirectTo
          ? { ...request, url: () => sent.redirectTo as string, redirectedFrom: () => request }
          : request;
        answered = answer({ ...sent, url: final.url(), method, body }, load);
        const response: FakeResponse = {
          request: () => final,
          status: () => answered.status ?? 200,
          allHeaders: () => Promise.resolve(answered.headers ?? {}),
          finished: () => Promise.resolve(answered.finished ?? null),
        };
        for (const listener of listeners) listener(response);
        waiters = waiters.filter((w) => {
          if (!w.predicate(response)) return true;
          w.resolve(response);
          return false;
        });
        if (sent.next) {
          // The page reads the response before it sends what comes next: a
          // turn later, as goto's hang limit knows.
          reading += 1;
          await nextTurn();
          reading -= 1;
          await Promise.all(sent.next.map(send));
        }
      }

      return Promise.resolve({
        request: {
          get: (url: string, options: unknown) => {
            setups.push({ url, options });
            if (typeof bypass === 'string') return Promise.reject(new Error(bypass));
            const { status, headers } = typeof bypass === 'number' ? { status: bypass, headers: {} } : bypass;
            return Promise.resolve({
              status: () => status,
              headers: () => headers,
              headersArray: () => Object.entries(headers).map(([name, value]) => ({ name, value })),
              dispose: async () => {},
            });
          },
        },
        route: (_pattern: string, h: Handler) => {
          handler = h;

          return Promise.resolve();
        },
        on: (_event: string, listener: (response: FakeResponse) => void) => listeners.push(listener),
        close: () => {
          contextClosed = true;

          return Promise.resolve();
        },
        newPage: () =>
          Promise.resolve({
            evaluate: () => Promise.resolve(paint?.(load)),
            on: (_event: 'requestfailed', listener: (request: FakeRequest) => void) => failedListeners.push(listener),
            waitForResponse: (predicate: (response: FakeResponse) => boolean, options: { timeout: number }) =>
              new Promise((resolve, reject) => {
                timeouts.push(options.timeout);
                waiters.push({
                  predicate,
                  resolve,
                  reject: () => reject(new Error(`Timeout ${options.timeout}ms exceeded`)),
                });
              }),
            goto: async (url: string, options: unknown) => {
              gotos.push({ url, options });
              if (gotoFails) throw new Error(gotoFails);
              if (gotoFailsAfterSending) {
                for (const sent of page(url, load)) send(sent).catch(() => {});
                throw new Error(gotoFailsAfterSending);
              }
              await send({ url, type: 'document' });
              const sending = page(url, load).map(send);
              do await nextTurn();
              while (reading > 0);
              hung += waiters.length;
              for (const w of waiters) w.reject(new Error('hang limit'));
              waiters = [];
              await Promise.all(sending);
            },
          }),
      });
    },
  };
  return {
    browser: browser as unknown as Browser,
    seen,
    aborted,
    contexts,
    setups,
    /** The timeout each waitForResponse was given. */
    timeouts,
    /** Each goto's URL and options. */
    gotos,
    refused,
    isClosed: () => closed,
    /** How many waits have ended at the hang limit. */
    hung: () => hung,
  };
}
