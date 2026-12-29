// The ink thread for unit tests: starting a real one takes about 100 ms. This one reads the ink in the
// test's own process, with the worker's own function. ink-worker.integration.test.ts runs the real one.
//
//     vi.mock('node:worker_threads', async () => ({ Worker: (await import('./test-ink-thread.ts')).InkThread }));

import { EventEmitter } from 'node:events';
import type { Screen } from './types.ts';

export class InkThread extends EventEmitter {
  postMessage({ screen, png }: { screen: Screen; png: Uint8Array }) {
    // capture.ts imports this in place of the real thread, so it can only be read later.
    void import('./capture.ts').then(({ withInk }) => {
      try {
        this.emit('message', withInk(screen, Buffer.from(png.buffer, png.byteOffset, png.byteLength)));
      } catch (error) {
        this.emit('error', error);
      }
    });
  }
  ref() {}
  unref() {}
}
