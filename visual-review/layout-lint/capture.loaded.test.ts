// What a capture runs in the page before it measures, run here over a fake document.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { LOADED } from './capture.ts';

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

const run = (images: ReturnType<typeof image>[]) => {
  vi.useFakeTimers();
  vi.stubGlobal('document', { images });
  vi.stubGlobal('requestAnimationFrame', (then: () => void) => then());
  return new Function(`return ${LOADED}`)() as Promise<boolean>;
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

  it('fails after ten seconds, naming the images still out', async () => {
    const a = image('http://x/a.png');
    const b = image('http://x/b.png');
    const loaded = run([a, b]);
    let gaveUp = false;
    loaded.catch(() => (gaveUp = true));
    const failed = expect(loaded).rejects.toThrow('still loading after 10 s: http://x/b.png');
    a.load();
    await vi.advanceTimersByTimeAsync(9_999);
    expect(gaveUp).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    await failed;
  });
});
