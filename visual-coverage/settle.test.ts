import { describe, expect, it, vi } from 'vitest';
import type { Page, PageRequest } from './keys.ts';
import { beforeClick, rethrowHang, settle, Unsettled, watch, click } from './settle.ts';

const request = (type = 'fetch', frame: () => { parentFrame(): unknown } = () => ({ parentFrame: () => null })) => ({
  url: () => 'http://app.test/x',
  resourceType: () => type,
  frame,
});

const turn = () => new Promise((next) => setImmediate(next));
/** Answers as a quiet page does. */
const still = (expr: string): unknown => (expr.startsWith('window.__crawlBusy') ? [] : true);

/** A page whose requests the test starts and ends. */
function fake(evaluate: (expr: string) => unknown = still) {
  const on = new Map<string, (r: PageRequest) => void>();
  const scripts: unknown[] = [];
  const page = {
    on: (event: string, listener: (r: PageRequest) => void) => void on.set(event, listener),
    addInitScript: (script: unknown) => Promise.resolve(void scripts.push(script)),
    // Answered as asked, a turn of the loop later, as a browser's round trip is.
    evaluate: async (expr: string) => {
      const answer = evaluate(expr);
      await turn();
      return answer;
    },
    waitForFunction: () => Promise.resolve(true),
  } as unknown as Page;
  const emit = (event: string, r: PageRequest) => on.get(event)!(r);
  return { page, emit, scripts };
}

describe('settle', () => {
  it('waits for every request in flight, finished or failed', async () => {
    const f = fake();
    await watch(f.page);
    const [a, b] = [request(), request()];
    f.emit('request', a);
    f.emit('request', b);
    let done = false;
    const settled = settle(f.page).then(() => (done = true));
    f.emit('requestfinished', a);
    await new Promise((next) => setTimeout(next, 0));
    expect(done).toBe(false);
    f.emit('requestfailed', b);
    await settled;
    expect(done).toBe(true);
  });

  it('looks again when a request starts while the frames are drawn', async () => {
    let frames = 0;
    const late = request();
    const f = fake((expr) => {
      if (!expr.startsWith('new Promise')) return true;
      if (++frames === 1) {
        f.emit('request', late);
        queueMicrotask(() => f.emit('requestfinished', late));
      }
      return true;
    });
    await watch(f.page);
    await settle(f.page);
    expect(frames).toBe(2);
  });

  it('waits for a request that a timer started just before it looked', async () => {
    const late = request();
    let asked = false;
    const f = fake((expr) => (expr.startsWith('window.__crawlBusy') ? [] : true));
    f.page.waitForFunction = () => {
      if (!asked) f.emit('request', late);
      asked = true;
      return Promise.resolve(true);
    };
    await watch(f.page);
    let done = false;
    const settled = settle(f.page).then(() => (done = true));
    for (let turn = 0; turn < 5; turn++) await new Promise((next) => setImmediate(next));
    expect(done).toBe(false);
    f.emit('requestfinished', late);
    await settled;
  });

  it('does not wait for what may never end, or for an iframe’s requests', async () => {
    const f = fake();
    await watch(f.page);
    for (const type of ['eventsource', 'websocket', 'media']) f.emit('request', request(type));
    f.emit(
      'request',
      request('fetch', () => ({ parentFrame: () => ({}) })),
    );
    await expect(settle(f.page)).resolves.toBeUndefined();
  });

  it('waits for a service worker’s request, which has no frame', async () => {
    const f = fake((expr) => (expr.startsWith('window.__crawlBusy') ? [] : true));
    await watch(f.page);
    f.emit(
      'request',
      request('fetch', () => {
        throw new Error('no frame');
      }),
    );
    await expect(settle(f.page, 10)).rejects.toThrow('http://app.test/x');
  });

  it('forgets the last document’s requests at the next load, and registers once', async () => {
    const f = fake();
    await watch(f.page);
    f.emit('request', request());
    await watch(f.page);
    await settle(f.page);
    expect(f.scripts).toHaveLength(1);
  });

  it('waits for the next document when a click leaves this one', async () => {
    let tries = 0;
    const f = fake((expr) => {
      if (expr.startsWith('new Promise') && ++tries === 1) throw new Error('Execution context was destroyed');
      return true;
    });
    await watch(f.page);
    await settle(f.page);
    expect(tries).toBe(2);
  });

  it('passes on an error that is the page’s own', async () => {
    const f = fake(() => {
      throw new Error('boom');
    });
    await watch(f.page);
    await expect(settle(f.page)).rejects.toThrow('boom');
  });

  it('does nothing for a page with no events', async () => {
    const page = {} as Page;
    await expect(watch(page)).resolves.toBeUndefined();
    await expect(settle(page)).resolves.toBeUndefined();
    await expect(beforeClick(page)).resolves.toBeUndefined();
  });

  it('asks the page nothing while a request is in flight, and gives its waits the limit', async () => {
    const f = fake();
    const waits: unknown[] = [];
    f.page.waitForFunction = (_expr, _arg, options) => Promise.resolve(void waits.push(options));
    await watch(f.page);
    const [a, b] = [request(), request()];
    f.emit('request', a);
    f.emit('request', b);
    const settled = settle(f.page, 5000);
    f.emit('requestfinished', a);
    await turn();
    await turn();
    expect(waits).toEqual([]);
    f.emit('requestfinished', b);
    await settled;
    expect(waits).toEqual([{ timeout: 5000 }]);
  });

  it('follows a page that takes no script', async () => {
    const f = fake();
    delete (f.page as { addInitScript?: unknown }).addInitScript;
    await expect(watch(f.page)).resolves.toBeUndefined();
    await expect(settle(f.page)).resolves.toBeUndefined();
  });

  it('counts the click’s timers afresh before a click', async () => {
    const asked: string[] = [];
    const f = fake((expr) => (asked.push(expr), still(expr)));
    await watch(f.page);
    await beforeClick(f.page);
    expect(asked).toEqual([expect.stringContaining('__crawlMark')]);
  });

  it.each(['most likely because of a navigation', 'because of navigation'])('waits on: %s', async (why) => {
    let tries = 0;
    const f = fake((expr) => {
      if (expr.startsWith('new Promise') && ++tries === 1) throw new Error(why);
      return still(expr);
    });
    await watch(f.page);
    await settle(f.page);
    expect(tries).toBe(2);
  });

  it('keeps the page’s own error as it is', async () => {
    const boom = new Error('boom');
    const f = fake(() => {
      throw boom;
    });
    await watch(f.page);
    await expect(settle(f.page)).rejects.toBe(boom);
  });

  it('takes a wait that reached the limit first for a hang', async () => {
    const f = fake();
    f.page.waitForFunction = () => {
      return Promise.reject(new Error('page.waitForFunction: Timeout 30000ms exceeded.\nCall log'));
    };
    await watch(f.page);
    const settled = settle(f.page);
    await expect(settled).rejects.toBeInstanceOf(Unsettled);
    await expect(settled).rejects.toThrow(
      /^the page did not settle within 30000 ms: Error: page\.waitForFunction: Timeout 30000ms exceeded\.$/,
    );
  });

  it('stops asking a page that never goes quiet once past the limit', async () => {
    let looks = 0;
    const f = fake((expr) => {
      if (expr.startsWith('window.__crawlBusy')) return ['1 timers'];
      looks += 1;
      return false;
    });
    await watch(f.page);
    await expect(settle(f.page, 10)).rejects.toThrow(/waiting for 1 timers$/);
    const asked = looks;
    for (let i = 0; i < 5; i++) await turn();
    expect(looks).toBe(asked);
  });

  it('names the requests of a page that no longer answers', async () => {
    const f = fake((expr) => {
      if (expr.startsWith('window.__crawlBusy')) throw new Error('closed');
      return true;
    });
    await watch(f.page);
    f.emit('request', request());
    await expect(settle(f.page, 10)).rejects.toThrow(/waiting for http:\/\/app\.test\/x$/);
  });

  it('leaves no timer behind', async () => {
    const f = fake();
    await watch(f.page);
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      await settle(f.page);
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it('lets no catch take a hang for a control that does nothing', () => {
    expect(() => rethrowHang(new Unsettled('hung'))).toThrow('hung');
    expect(() => rethrowHang(new Error('not clickable'))).not.toThrow();
  });
});

describe('click', () => {
  const target = (refuses: boolean) => {
    const calls: unknown[] = [];
    const locator = {
      click: (options: { trial?: boolean }) => {
        calls.push(options);
        if (refuses) return Promise.reject(new Error('covered'));

        return Promise.resolve();
      },
    };
    return { calls, locator: locator as unknown as Parameters<typeof click>[0] };
  };

  it('finds the control clickable in 3 s, then gives the page 30 s to handle the click', async () => {
    const { calls, locator } = target(false);
    await click(locator);
    expect(calls).toEqual([{ trial: true, timeout: 3000 }, { timeout: 30_000 }]);
  });

  const timedOut = (log: string) => {
    const calls: unknown[] = [];
    const locator = {
      click: (options: { trial?: boolean; timeout: number }) => {
        calls.push(options);
        if (options.timeout === 3000) return Promise.reject(Object.assign(new Error(log), { name: 'TimeoutError' }));

        return Promise.resolve();
      },
    };
    return { calls, locator: locator as unknown as Parameters<typeof click>[0] };
  };
  const found = 'locator.click: Timeout 3000ms exceeded.\n  - locator resolved to <button>';

  it('gives a trial that was only slow the hang limit', async () => {
    const { calls, locator } = timedOut(`${found}\n  - waiting for element to be visible, enabled and stable`);
    await click(locator);
    expect(calls).toEqual([{ trial: true, timeout: 3000 }, { trial: true, timeout: 30_000 }, { timeout: 30_000 }]);
  });

  it.each([
    `${found}\n  - <div></div> intercepts pointer events`,
    `${found}\n  - element is not enabled`,
    `${found}\n  - element is outside of the viewport`,
    'locator.click: Timeout 3000ms exceeded.\n  - waiting for locator',
  ])('throws at once for a control with something in its way, or gone: %s', async (log) => {
    const { calls, locator } = timedOut(log);
    await expect(click(locator)).rejects.toThrow('Timeout');
    expect(calls).toHaveLength(1);
  });

  it('gives a trial no second turn once it has had the hang limit', async () => {
    let calls = 0;
    const locator = {
      click: () => {
        calls++;
        return Promise.reject(Object.assign(new Error(found), { name: 'TimeoutError' }));
      },
    };
    await expect(click(locator as unknown as Parameters<typeof click>[0], 30_000)).rejects.toThrow('Timeout');
    expect(calls).toBe(1);
  });

  it('throws at once for any other failure, whatever its words', async () => {
    const locator = { click: async () => Promise.reject(new Error(`${found}\n  - waiting for element`)) };
    await expect(click(locator as unknown as Parameters<typeof click>[0])).rejects.toThrow('Timeout');
    const thrown = {
      click: () =>
        Promise.resolve().then(() => {
          throw found as unknown;
        }),
    };
    await expect(click(thrown as unknown as Parameters<typeof click>[0])).rejects.toBe(found);
  });

  it('never clicks a control the trial refused', async () => {
    const { calls, locator } = target(true);
    await expect(click(locator)).rejects.toThrow('covered');
    expect(calls).toEqual([{ trial: true, timeout: 3000 }]);
  });
});
