// When a click is done (ci#317). Every click of the crawl, the panels and the owner goes through it.
//
// A time window dropped screens on a loaded runner. So a click is read once the page has nothing left
// to do:
//
// - no request in flight;
// - no timer the click set, of TIMER_CAP_MS or less, still waiting;
// - no animation or transition that short still running;
// - two frames drawn since.
//
// Streams, sockets, media and iframes are not waited for.

import type { Locator, Page, PageRequest } from './keys.ts';

/** The longest delay a click's timer or animation may ask for and still be waited for. */
const TIMER_CAP_MS = 1500;
/** Only ends a hang: reaching it fails, and never counts as "opened nothing". */
const SETTLE_LIMIT_MS = 30_000;
/** How long a control has to be clickable before Playwright's log is asked what holds it up. */
export const CLICK_LIMIT_MS = 3000;
/** Only ends a hang. A loaded machine can take seconds to handle a click it was given. */
export const HANDLED_LIMIT_MS = 30_000;

/** What Playwright's call log says of a control that something is wrong with. */
const BLOCKED = /intercepts pointer events|element is not |outside of the viewport/;

/**
 * A trial that ran out of time with nothing in its way. Its control was found, and the log names no
 * cover or fault.
 */
const onlySlow = (error: unknown): boolean =>
  error instanceof Error &&
  error.name === 'TimeoutError' &&
  error.message.includes('locator resolved to') &&
  !BLOCKED.test(error.message);

/**
 * Clicks, after a trial finds the control ready. `ready` is the trial's limit, and a trial that was
 * only slow gets the hang's.
 */
export async function click(target: Locator, ready: number = CLICK_LIMIT_MS): Promise<void> {
  try {
    await target.click({ trial: true, timeout: ready });
  } catch (error) {
    // A trial already given the hang's limit has had its time.
    if (ready >= HANDLED_LIMIT_MS || !onlySlow(error)) throw error;
    await target.click({ trial: true, timeout: HANDLED_LIMIT_MS });
  }
  await target.click({ timeout: HANDLED_LIMIT_MS });
}

/** A page that never ran out of things to do. No caller may take it for a control that does nothing. */
export class Unsettled extends Error {}

/** Throws `error` on when it is a hang, for a `catch` that skips what it caught. */
export function rethrowHang(error: unknown): void {
  if (error instanceof Unsettled) throw error;
}

const NEVER_ENDS = new Set(['eventsource', 'websocket', 'media']);

/**
 * Put in every document before the app's code, which may keep its own `setTimeout`. It is text, as
 * Stryker instruments function source.
 */
export const TIMERS = `(() => {
  if (window.__crawlBusy) return;
  const set = window.setTimeout;
  const clearOne = window.clearTimeout;
  const clearEvery = window.clearInterval;
  const waiting = new Map();
  // Per callback and delay since the last mark: how often it was set, and the delays added up. A poll
  // or a chain sets the same one again and again, also across an \`await\`, so it soon counts no more.
  const spent = new Map();
  let epoch = 0;
  let current = null;
  window.setTimeout = function (run, ms, ...args) {
    if (typeof run !== 'function') return set.call(window, run, ms, ...args);
    // Set, one after another, by a timer older than the click: the page's own.
    const timer = { epoch, own: Boolean(current && (current.epoch < epoch || current.own)) };
    const delay = Number(ms) || 0;
    const kind = delay + ' ' + String(run);
    const used = spent.get(kind) ?? { times: 0, ms: 0 };
    const id = set.call(window, function () {
      waiting.delete(id);
      const outer = current;
      current = timer;
      try {
        run.apply(this, args);
      } finally {
        current = outer;
      }
    }, ms);
    if (!timer.own && used.times < 10 && used.ms + delay <= ${TIMER_CAP_MS}) {
      spent.set(kind, { times: used.times + 1, ms: used.ms + delay });
      waiting.set(id, { kind, delay });
    }
    return id;
  };
  // Either clears either's timer. A cleared one (a debounce) was not waited for, so it costs nothing.
  const dropped = (id) => {
    const timer = waiting.get(id);
    if (!timer) return;
    waiting.delete(id);
    const used = spent.get(timer.kind);
    spent.set(timer.kind, { times: used.times - 1, ms: used.ms - timer.delay });
  };
  window.clearTimeout = function (id) {
    dropped(id);
    return clearOne.call(window, id);
  };
  window.clearInterval = function (id) {
    dropped(id);
    return clearEvery.call(window, id);
  };
  window.__crawlMark = () => {
    epoch += 1;
    waiting.clear();
    spent.clear();
  };
  window.__crawlBusy = () => {
    const moving = document.getAnimations().filter(
      (a) =>
        a.playState === 'running' &&
        a.timeline === document.timeline &&
        a.effect !== null &&
        a.effect.getComputedTiming().endTime <= ${TIMER_CAP_MS},
    );
    return [...(waiting.size ? [waiting.size + ' timers'] : []), ...(moving.length ? [moving.length + ' animations'] : [])];
  };
})()`;

const MARK = `window.__crawlMark?.()`;
const BUSY = `window.__crawlBusy?.() ?? []`;
const QUIET = `(${BUSY}).length === 0`;
const TWO_FRAMES = `new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(() => done(true))))`;

interface Net {
  pending: Set<PageRequest>;
  /** the last request to start */
  latest?: PageRequest;
  idle: (() => void)[];
}

const nets = new WeakMap<Page, Net>();

const inFrame = (request: PageRequest): boolean => {
  let framed = false;
  try {
    framed = request.frame().parentFrame() !== null;
  } catch {
    // A service worker's request has no frame, so it is no iframe's.
  }
  return framed;
};

/**
 * Starts following a page's requests and timers. Called before each load, which drops what the last
 * document had in flight. A page with no events (a test's fake) has nothing to wait for.
 */
export async function watch(page: Page): Promise<void> {
  if (!page.on) return;
  const known = nets.get(page);
  if (known) {
    known.pending.clear();
    return;
  }
  const net: Net = { pending: new Set(), idle: [] };
  nets.set(page, net);
  page.on('request', (request) => {
    if (NEVER_ENDS.has(request.resourceType()) || inFrame(request)) return;
    net.pending.add(request);
    net.latest = request;
  });
  const ended = (request: PageRequest): void => {
    net.pending.delete(request);
    if (net.pending.size === 0) for (const done of net.idle.splice(0)) done();
  };
  page.on('requestfinished', ended);
  page.on('requestfailed', ended);
  await page.addInitScript?.({ content: TIMERS });
}

/** Waits until the page has nothing left to do. Throws `Unsettled` when it never does. */
export async function settle(page: Page, limit: number = SETTLE_LIMIT_MS): Promise<void> {
  const net = nets.get(page);
  if (!net) return;
  let over = false;
  const quiet = async (): Promise<void> => {
    while (!over) {
      try {
        if (net.pending.size > 0) await new Promise<void>((done) => net.idle.push(done));
        await page.waitForFunction(QUIET, undefined, { timeout: limit });
        const { latest } = net;
        await page.evaluate(TWO_FRAMES);
        if ((await page.evaluate(QUIET)) && net.latest === latest && net.pending.size === 0) return;
      } catch (error) {
        // The click led to another document: that one is waited for instead.
        if (!/context was destroyed|because of (a )?navigation/i.test(String(error))) throw error;
      }
    }
    // Past the limit, only the hang below may answer: returning here would pass for a settled page.
    await new Promise<never>(() => undefined);
  };
  let timer: ReturnType<typeof setTimeout> | undefined;
  const hung = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      over = true;
      const urls = [...net.pending].map((r) => r.url());
      void page
        .evaluate(BUSY)
        .catch(() => [])
        .then((busy) => {
          const what = [...urls, ...(busy as string[])].join(', ') || 'new requests, one after another';
          reject(new Unsettled(`the page did not settle within ${limit} ms, waiting for ${what}`));
        });
    }, limit);
  });
  try {
    await Promise.race([quiet(), hung]);
  } catch (error) {
    // waitForFunction has the same limit, and may reach it first.
    if (!/Timeout .*exceeded/i.test(String(error))) throw error;
    throw new Unsettled(`the page did not settle within ${limit} ms: ${String(error).split('\n')[0]}`);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Call before a click, so that only its own timers are waited for. The page is settled already: a
 * load and a click each end with `settle`.
 */
export async function beforeClick(page: Page): Promise<void> {
  if (nets.has(page)) await page.evaluate(MARK);
}
