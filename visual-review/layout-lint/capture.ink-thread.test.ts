// The ink threads kept between captures: which are reused, and which are dropped.

import { EventEmitter } from 'node:events';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Screen } from './types.ts';

const threads = vi.hoisted((): { all: FakeThread[] } => ({ all: [] }));
type FakeThread = EventEmitter & { held: boolean; posted: unknown[] };

vi.mock('node:worker_threads', async (original) => {
  const { EventEmitter: Emitter } = await import('node:events');
  class Worker extends Emitter {
    held = true;
    posted: unknown[] = [];
    constructor() {
      super();
      threads.all.push(this);
    }
    postMessage(message: unknown): void {
      this.posted.push(message);
    }
    ref(): void {
      this.held = true;
    }
    unref(): void {
      this.held = false;
    }
  }
  return { ...(await original<object>()), Worker };
});

const screen = { width: 1, height: 1, items: [] } as unknown as Screen;
const png = Buffer.from([0]);

// a fresh pool for each test
let inkOnWorker: (typeof import('./capture.ts'))['inkOnWorker'];
beforeEach(async () => {
  threads.all.length = 0;
  vi.resetModules();
  ({ inkOnWorker } = await import('./capture.ts'));
});

/** One read, answered by the thread that took it: the last one asked. */
async function read(thread = () => threads.all.at(-1)!): Promise<void> {
  const done = inkOnWorker(screen, png);
  thread().emit('message', screen);
  await done;
}

describe('the ink threads', () => {
  it('uses an idle thread again, which holds the process only while it reads', async () => {
    await read();
    expect(threads.all[0].posted).toEqual([{ screen, png: new Uint8Array(png) }]);
    expect(threads.all[0].held).toBe(false);
    const done = inkOnWorker(screen, png);
    expect(threads.all).toHaveLength(1);
    expect(threads.all[0].held).toBe(true);
    threads.all[0].emit('message', screen);
    await done;
    expect(threads.all[0].listenerCount('error')).toBe(0);
  });

  it('drops an idle thread that exits', async () => {
    await read();
    threads.all[0].emit('exit');
    await read();
    expect(threads.all).toHaveLength(2);
  });

  it('keeps the idle thread when a busy one exits', async () => {
    const first = inkOnWorker(screen, png);
    const second = inkOnWorker(screen, png);
    threads.all[0].emit('message', screen);
    await first;
    threads.all[1].emit('exit');
    await read(() => threads.all[0]);
    expect(threads.all).toHaveLength(2);
    threads.all[1].emit('message', screen);
    await second;
  });

  it('does not keep a thread that threw', async () => {
    const done = inkOnWorker(screen, png);
    threads.all[0].emit('error', new Error('broke'));
    await expect(done).rejects.toThrow('broke');
    expect(threads.all[0].listenerCount('message')).toBe(0);
    await read();
    expect(threads.all).toHaveLength(2);
  });
});
