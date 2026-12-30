// What a capture runs in the page before it measures, run here over a fake document.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { LOADED } from './capture.ts';
import { pageFunction } from '../../lib/test-page-function.ts';

/** An image that loads when `load` is called. */
function image(currentSrc: string) {
  let heard: (() => void) | undefined;
  const img = {
    currentSrc,
    loading: 'eager',
    complete: false,
    addEventListener: (event: string, then: () => void) => {
      if (event === 'load') heard = then;
    },
    load: () => {
      img.complete = true;
      heard!();
    },
  };
  return img;
}

const run = (images: ReturnType<typeof image>[], frame: (then: () => void) => void = (then) => then()) => {
  vi.useFakeTimers();
  vi.stubGlobal('document', { images });
  vi.stubGlobal('requestAnimationFrame', frame);
  return pageFunction<() => Promise<boolean>>(`return ${LOADED}`)();
};

describe('LOADED', () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('resolves once every image has loaded', async () => {
    const a = image('http://x/a.png');
    const loaded = run([a]);
    a.load();
    await expect(loaded).resolves.toBe(true);
    expect(vi.getTimerCount()).toBe(0);
  });

  // the first frames of a heavy page at the picture's size take seconds on a CI runner
  it('waits for two frames that take six seconds each', async () => {
    const loaded = run([], (then) => void setTimeout(then, 6_000));
    const resolved = expect(loaded).resolves.toBe(true);
    await vi.advanceTimersByTimeAsync(12_000);
    await resolved;
  });

  it('fails after a minute, naming the images still out', async () => {
    const a = image('http://x/a.png');
    const b = image('http://x/b.png');
    const loaded = run([a, b]);
    let gaveUp = false;
    loaded.catch(() => (gaveUp = true));
    const failed = expect(loaded).rejects.toThrow('still loading after 60 s: http://x/b.png');
    a.load();
    await vi.advanceTimersByTimeAsync(59_999);
    expect(gaveUp).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    await failed;
  });
});
