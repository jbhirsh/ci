// What settle.ts's in-page script counts as still to do, run here against a window with a manual
// clock. In a browser these cases take seconds of real timers. settle.integration.test.ts checks the
// script is wired to a real page.

import { describe, expect, it } from 'vitest';
import { TIMERS } from './settle.ts';
import { pageFunction } from '../lib/test-page-function.ts';

type Run = () => void;
interface Window {
  setTimeout: (run: Run | string, ms?: number) => number;
  clearTimeout: (id: number) => void;
  clearInterval: (id: number) => void;
  __crawlMark: () => void;
  __crawlBusy: () => string[];
}

/** A window with the script in it, whose timers fire only when the test asks. */
function page(animations: unknown[] = []) {
  const queue = new Map<number, Run | string>();
  /** the delays the real setTimeout was given */
  const delays: (number | undefined)[] = [];
  let ids = 0;
  const window = {
    setTimeout: (run: Run | string, ms?: number) => (delays.push(ms), queue.set(++ids, run), ids),
    clearTimeout: (id: number) => void queue.delete(id),
    clearInterval: (id: number) => void queue.delete(id),
  } as unknown as Window;
  const document = { timeline: 'page', getAnimations: () => animations };
  pageFunction<(w: object, d: object) => void>(TIMERS, ['window', 'document'])(window, document);
  /** Fires the oldest timer. */
  const fire = () => {
    const [id, run] = queue.entries().next().value!;
    queue.delete(id);
    if (typeof run === 'function') run();
  };
  return { window, fire, delays };
}

const busy = (w: Window) => w.__crawlBusy();

/** How many times a chain of `ms` timers, started by `start`, is waited for. */
function waits(ms: number, start: (w: Window, chain: Run) => void): number {
  const { window, fire } = page();
  window.__crawlMark();
  const chain = () => window.setTimeout(chain, ms);
  start(window, chain);
  let times = 0;
  while (busy(window).length && times < 100) {
    fire();
    times += 1;
  }
  return times;
}

describe('the timers a click set', () => {
  it('are waited for until they fire', () => {
    const { window, fire } = page();
    window.__crawlMark();
    window.setTimeout(() => {}, 100);
    window.setTimeout(() => {}, 200);
    expect(busy(window)).toEqual(['2 timers']);
    fire();
    fire();
    expect(busy(window)).toEqual([]);
  });

  it('are set for the delay the page asked for', () => {
    const { window, delays } = page();
    window.__crawlMark();
    window.setTimeout(() => {}, 300);
    // Reflect, as the lint refuses a string timer written out, and a string timer is what is tested.
    Reflect.apply(window.setTimeout, window, ['later()', 40]);
    expect(delays).toEqual([300, 40]);
  });

  it('are waited for no more after ten of one kind', () => {
    expect(waits(20, (_, chain) => chain())).toBe(10);
  });

  it('are waited for no more once one kind adds up past 1500 ms', () => {
    expect(waits(700, (_, chain) => chain())).toBe(2);
  });

  it('are not waited for past 1500 ms, or when the callback is text', () => {
    const { window } = page();
    window.__crawlMark();
    window.setTimeout(() => {}, 1501);
    Reflect.apply(window.setTimeout, window, ['later()', 10]);
    expect(busy(window)).toEqual([]);
    window.setTimeout(() => {}, 1500);
    expect(busy(window)).toEqual(['1 timers']);
  });

  it('cost nothing when cleared, by either call', () => {
    const { window } = page();
    window.__crawlMark();
    const run = () => {};
    for (let i = 0; i < 20; i++) window.clearTimeout(window.setTimeout(run, 500));
    window.clearInterval(window.setTimeout(run, 500));
    expect(busy(window)).toEqual([]);
    window.setTimeout(run, 500);
    expect(busy(window)).toEqual(['1 timers']);
  });

  it("leave out the chain of a timer older than the click: it is the page's own", () => {
    const { window, fire } = page();
    const chain = () => window.setTimeout(chain, 20);
    window.setTimeout(chain, 20);
    window.__crawlMark();
    fire();
    expect(busy(window)).toEqual([]);
  });

  it('count a short running animation, and no long, paused or other-timeline one', () => {
    const animation = (endTime: number, playState = 'running', timeline = 'page') => ({
      playState,
      timeline,
      effect: { getComputedTiming: () => ({ endTime }) },
    });
    const { window } = page([
      animation(100),
      animation(2000),
      animation(100, 'paused'),
      animation(100, 'running', 'scroll'),
    ]);
    expect(busy(window)).toEqual(['1 animations']);
  });
});
