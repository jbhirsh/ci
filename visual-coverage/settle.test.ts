import { describe, expect, it } from 'vitest';
import type { Page, PageRequest } from './keys.ts';
import { beforeClick, rethrowHang, settle, Unsettled, watch } from './settle.ts';

const request = (type = 'fetch', frame: () => { parentFrame(): unknown } = () => ({ parentFrame: () => null })) =>
  ({ url: () => 'http://app.test/x', resourceType: () => type, frame }) as PageRequest;

/** A page whose requests the test starts and ends. */
function fake(evaluate: (expr: string) => unknown = (expr) => (expr.startsWith('window.__crawlBusy') ? [] : true)) {
  const on = new Map<string, (r: PageRequest) => void>();
  const scripts: unknown[] = [];
  const page = {
    on: (event: string, listener: (r: PageRequest) => void) => void on.set(event, listener),
    addInitScript: async (script: unknown) => void scripts.push(script),
    // A turn of the loop, as a real round trip to a browser takes, so a limit can be reached.
    evaluate: async (expr: string) => (await new Promise((next) => setImmediate(next)), evaluate(expr)),
    waitForFunction: async () => true,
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
    f.page.waitForFunction = async () => {
      if (!asked) f.emit('request', late);
      asked = true;
      return true;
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
    await settle(f.page);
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

  it('fails a page that keeps a timer or an animation going, naming it', async () => {
    const f = fake((expr) => (expr.startsWith('window.__crawlBusy') ? ['1 timers'] : false));
    await watch(f.page);
    await expect(settle(f.page, 10)).rejects.toThrow('1 timers');
  });

  it('does nothing for a page with no events', async () => {
    const page = {} as Page;
    await watch(page);
    await settle(page);
    await beforeClick(page);
  });

  it('lets no catch take a hang for a control that does nothing', () => {
    expect(() => rethrowHang(new Unsettled('hung'))).toThrow('hung');
    expect(() => rethrowHang(new Error('not clickable'))).not.toThrow();
  });
});
