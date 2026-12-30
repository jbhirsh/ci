// @vitest-environment jsdom
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { KEY_LABEL, OVERLAY_SCRIPT } from './overlay.ts';
import {
  ANIMATIONS_DONE,
  FIRST_FRAME_MS,
  LAST_FRAME_MS,
  PAINTED,
  PICTURES_LOADED,
  QUALITY,
  REPAINT,
  clockOffset,
  recordFrames,
  showPointer,
  waitForPictures,
  waitForStill,
} from './record.ts';
import { frameName } from './timeline.ts';
import { pageFunction } from '../lib/test-page-function.ts';

// jsdom's, which this file runs in (the repo's lint knows Node's globals).
const { document } = globalThis;

const temp = () => mkdtempSync(path.join(tmpdir(), 'gif-record-'));
/**
 * Any fake, as the structural type a function asks for.
 */
const as = (fake: unknown) => fake as never;

describe('showPointer', () => {
  it('draws the overlay from an init script, on every page the context opens', async () => {
    const addInitScript = vi.fn(() => Promise.resolve());
    await showPointer({ exposeBinding: () => Promise.resolve(), addInitScript });
    expect(addInitScript).toHaveBeenCalledWith({ content: OVERLAY_SCRIPT });
  });

  it("answers the overlay's key names from Node, bound before the overlay's first page", async () => {
    const calls: string[] = [];
    let binding: ((source: unknown, sent: unknown) => unknown) | undefined;
    await showPointer({
      exposeBinding: (name, fn) => {
        calls.push(`bind ${name}`);
        binding = fn;
        return Promise.resolve();
      },
      addInitScript: () => Promise.resolve(calls.push('script')),
    });
    expect(calls).toEqual([`bind ${KEY_LABEL}`, 'script']);
    const press = { key: 'k', shiftKey: true, ctrlKey: true, altKey: false, metaKey: false };
    expect(binding?.({}, press)).toBe('Ctrl+Shift+K');
    expect(binding?.({}, { ...press, key: 'Shift', ctrlKey: false })).toBeNull();
    // What a plain Event('keydown') sends: no key.
    expect(binding?.({}, { ...press, key: undefined })).toBeNull();
  });
});

describe('waitForPictures', () => {
  it('waits for the pictures in view', async () => {
    const waitForFunction = vi.fn(() => Promise.resolve());
    expect(await waitForPictures({ waitForFunction, isClosed: () => false }, 5000)).toBe(true);
    expect(waitForFunction).toHaveBeenCalledWith(PICTURES_LOADED, undefined, { timeout: 5000 });
  });

  it('gives up with a warning, not an error, after 20 s by default; silently on a closed page', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      const waitForFunction = vi.fn(() => Promise.reject(new Error('Timeout')));
      expect(await waitForPictures({ waitForFunction, isClosed: () => false })).toBe(false);
      expect(waitForFunction).toHaveBeenCalledWith(PICTURES_LOADED, undefined, { timeout: 20_000 });
      expect(warn).toHaveBeenCalledWith("pr-gif: some pictures in view hadn't loaded after 20 s");
      await waitForPictures({ waitForFunction, isClosed: () => true });
      expect(warn).toHaveBeenCalledTimes(1);
    } finally {
      warn.mockRestore();
    }
  });

  it('counts a picture loaded or broken, out of view, or with no src', () => {
    // The check itself, run here against jsdom's images.
    const check = () => pageFunction(`return ${PICTURES_LOADED}`)() as boolean;
    const img = document.createElement('img');
    document.body.append(img);
    const box = (top: number, width = 100) =>
      vi.spyOn(img, 'getBoundingClientRect').mockReturnValue({
        top,
        bottom: top + 50,
        width,
      } as ReturnType<typeof document.body.getBoundingClientRect>);
    const complete = (value: boolean) => Object.defineProperty(img, 'complete', { value, configurable: true });
    try {
      box(10);
      // A lazy picture in view that hasn't started yet still counts.
      img.setAttribute('src', 'https://upload.wikimedia.org/a.jpg');
      img.loading = 'lazy';
      complete(false);
      expect(check()).toBe(false);
      // Loaded, or broken: either way, what the site shows.
      complete(true);
      expect(check()).toBe(true);
      complete(false);
      // Below the fold, above it, or not laid out.
      box(5000);
      expect(check()).toBe(true);
      box(-60);
      expect(check()).toBe(true);
      box(10, 0);
      expect(check()).toBe(true);
      // No src.
      box(10);
      img.removeAttribute('src');
      expect(check()).toBe(true);
    } finally {
      img.remove();
    }
  });
});

describe('waitForStill', () => {
  it('waits for the animations to end, then for a painted frame', async () => {
    const waitForFunction = vi.fn(() => Promise.resolve());
    expect(await waitForStill({ waitForFunction, isClosed: () => false }, 900)).toBe(true);
    expect(waitForFunction.mock.calls).toEqual([
      [ANIMATIONS_DONE, undefined, { timeout: 900 }],
      [PAINTED, undefined, { timeout: 900 }],
    ]);
  });

  it('gives up with a warning, not an error, after 5 s by default; silently on a closed page', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      const waitForFunction = vi.fn(() => Promise.reject(new Error('Timeout')));
      expect(await waitForStill({ waitForFunction, isClosed: () => false })).toBe(false);
      expect(waitForFunction).toHaveBeenCalledWith(ANIMATIONS_DONE, undefined, { timeout: 5000 });
      expect(warn).toHaveBeenCalledWith('pr-gif: the page was still moving after 5 s');
      expect(await waitForStill({ waitForFunction, isClosed: () => true })).toBe(false);
      expect(warn).toHaveBeenCalledTimes(1);
    } finally {
      warn.mockRestore();
    }
  });

  it('counts only an animation that is running and will end', () => {
    // The check itself, run here against faked animations.
    const check = (playState: string, endTime: unknown) => {
      const effect = { getComputedTiming: () => ({ endTime }) };
      Object.defineProperty(document, 'getAnimations', {
        value: () => [{ playState, effect }],
        configurable: true,
      });
      return pageFunction(`return ${ANIMATIONS_DONE}`)() as boolean;
    };
    try {
      expect(check('running', 350)).toBe(false);
      expect(check('finished', 350)).toBe(true);
      expect(check('paused', 350)).toBe(true);
      // Endless, or driven by scrolling (no number of ms).
      expect(check('running', Infinity)).toBe(true);
      expect(check('running', { value: 100, unit: 'percent' })).toBe(true);
    } finally {
      Reflect.deleteProperty(document, 'getAnimations');
    }
  });

  it('resolves only after a second frame', async () => {
    const frames: (() => void)[] = [];
    vi.stubGlobal('requestAnimationFrame', (fn: () => void) => frames.push(fn));
    try {
      let painted = false;
      const done = (pageFunction(`return ${PAINTED}`)() as Promise<unknown>).then(() => (painted = true));
      frames.shift()?.();
      await Promise.resolve();
      expect(painted).toBe(false);
      frames.shift()?.();
      await done;
      expect(painted).toBe(true);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

describe('clockOffset', () => {
  it("trusts stamps on the epoch's clock, and shifts any other to the first frame's arrival", () => {
    expect(clockOffset(1_000_000, 1_000_050)).toBe(0);
    expect(clockOffset(1_000_000, 1_009_999)).toBe(0);
    // Exactly 10 s off, either way, is still the epoch's clock.
    expect(clockOffset(1_000_000, 1_010_000)).toBe(0);
    expect(clockOffset(1_010_000, 1_000_000)).toBe(0);
    expect(clockOffset(1_010_000, 1_000_000 - 1)).toBe(-10_001);
    expect(clockOffset(5000, 1_700_000_000_000)).toBe(1_700_000_000_000 - 5000);
  });
});

/**
 * A JPEG's start: an APP0 segment, then a frame header of this size, and
 * `tag` after.
 */
function jpeg(width: number, height: number, tag = '') {
  const head = Buffer.from([
    0xff,
    0xd8,
    0xff,
    0xe0,
    0x00,
    0x04,
    0x00,
    0x00,
    0xff,
    0xc0,
    0x00,
    0x11,
    0x08,
    height >> 8,
    height & 0xff,
    width >> 8,
    width & 0xff,
    0x03,
  ]);
  return Buffer.concat([head, Buffer.from(tag)]);
}

describe('recordFrames', () => {
  // Screencast and clock are faked, so load can't change frame counts or
  // timing.
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  /**
   * A fake screencasting page: JPEGs every 5 ms, stamped as `stamps`, alike in
   * runs of `same`, sized per `size`. Its overlay reports `ticks` and `moves`.
   */
  function fakePage({
    stamps = () => Date.now() - 2,
    size,
    sizeAt,
    viewport = { width: 1100, height: 640 },
    dpr = 1,
    silent = false,
    same = 1,
    moves = [],
    ticks = [],
    evaluateFails = false,
    noScreencast = false,
  }: {
    stamps?: (n: number) => number;
    size?: { width: number; height: number };
    /** the header size of frame n, where it differs from frame to frame */
    sizeAt?: (n: number) => { width: number; height: number };
    viewport?: { width: number; height: number };
    dpr?: number;
    silent?: boolean;
    same?: number;
    moves?: unknown;
    ticks?: unknown;
    evaluateFails?: boolean;
    noScreencast?: boolean;
  } = {}) {
    let sending: ReturnType<typeof setInterval> | undefined;
    let n = 0;
    const loads: (() => unknown)[] = [];
    const screencast = {
      start: vi.fn(({ onFrame }: { onFrame: (frame: { data: Buffer; timestamp: number }) => void }) => {
        if (!silent) {
          sending = setInterval(() => {
            const i = n++;
            const tag = `frame ${Math.floor(i / same)}`;
            const header = sizeAt ? sizeAt(i) : size;
            const data = header ? jpeg(header.width, header.height, tag) : Buffer.from(tag);
            onFrame({ data, timestamp: stamps(i) });
          }, 5);
        }
        return Promise.resolve({});
      }),
      stop: vi.fn(() => {
        clearInterval(sending);
        return Promise.resolve();
      }),
    };
    const page = {
      screencast: noScreencast ? undefined : screencast,
      viewportSize: () => viewport,
      evaluate: vi.fn((script: string) => {
        if (script === 'devicePixelRatio') return Promise.resolve(dpr);
        if (evaluateFails) return Promise.reject(new Error('page closed'));
        if (script.includes('__prGifTicks ||')) return Promise.resolve(ticks);
        if (script.includes('__prGifMoves ||')) return Promise.resolve(moves);
        return Promise.resolve(undefined);
      }),
      on: vi.fn((_event: string, fn: () => unknown) => loads.push(fn)),
      off: vi.fn(),
    };
    return { page, screencast, sent: () => n, loads };
  }
  const frameText = (dir: string, i: number) => readFileSync(path.join(dir, frameName(i))).toString();

  it('keeps the frames painted until stopped, thinned, with their timeline and crop', async () => {
    const dir = path.join(temp(), 'frames');
    // Whatever was there goes.
    mkdirSync(dir, { recursive: true });
    writeFileSync(path.join(dir, 'stale.jpg'), 'old');
    const { page, screencast, sent, loads } = fakePage({
      stamps: (n) => 1_700_000_000_000 + n * 100,
    });
    const clip = { x: 0, y: 80, width: 900, height: 400 };
    const stop = await recordFrames(as(page), clip, dir);
    // The clip is set on the page now, and again on each page it loads.
    expect(page.evaluate).toHaveBeenCalledWith(`window.__prGifClip = ${JSON.stringify(clip)}`);
    expect(loads).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(60);
    const recording = await stop();
    expect(recording.sent).toBe(sent());
    expect(recording.sent).toBeGreaterThan(3);
    // 100 ms apart by their stamps: every one kept, each its own GIF frame.
    expect(recording.stills).toBe(recording.sent);
    expect(recording.rests).toEqual([]);
    const files = readdirSync(dir).sort();
    expect(files).toContain('frames.ffconcat');
    expect(files).toContain('crop.txt');
    expect(files).not.toContain('stale.jpg');
    expect(files).toContain(frameName(0));
    expect(frameText(dir, 0)).toBe('frame 0');
    expect(readFileSync(path.join(dir, 'crop.txt'), 'utf8')).toBe('crop=900:400:0:80');
    const list = readFileSync(path.join(dir, 'frames.ffconcat'), 'utf8');
    expect(
      list.startsWith(`ffconcat version 1.0\nfile '${frameName(0)}'\noption framerate 100\nduration 0.100\n`),
    ).toBe(true);
    // Full viewport at its density: unsized, Playwright fits 800 px and drops density.
    expect(screencast.start).toHaveBeenCalledWith(
      expect.objectContaining({ size: { width: 1100, height: 640 }, quality: QUALITY }),
    );
    expect(screencast.stop).toHaveBeenCalledTimes(1);
    expect(page.off).toHaveBeenCalledWith('domcontentloaded', loads[0]);
    expect(page.evaluate).toHaveBeenCalledWith('delete window.__prGifClip');
  });

  it('merges frames alike into one, and thins a fast stream to the frame rate asked', async () => {
    const dir = temp();
    // A frame every 5 ms by its stamp, every 4 alike.
    const { page } = fakePage({ stamps: (n) => 1_700_000_000_000 + n * 5, same: 4 });
    const stop = await recordFrames(as(page), { x: 0, y: 0, width: 10, height: 10 }, dir, {
      fps: 50,
    });
    await vi.advanceTimersByTimeAsync(80);
    const { sent, stills } = await stop();
    expect(stills).toBeLessThan(sent / 3);
  });

  it('asks for frames at the page’s density, and crops in their pixels', async () => {
    const dir = temp();
    const { page, screencast } = fakePage({ viewport: { width: 402, height: 874 }, dpr: 2 });
    const stop = await recordFrames(as(page), { x: 0, y: 80, width: 402, height: 400 }, dir);
    expect(screencast.start).toHaveBeenCalledWith(expect.objectContaining({ size: { width: 804, height: 1748 } }));
    await vi.advanceTimersByTimeAsync(20);
    await stop();
    expect(readFileSync(path.join(dir, 'crop.txt'), 'utf8')).toBe('crop=804:800:0:160');
  });

  it('asks for whole even pixels, as Playwright rounds them, and crops by that', async () => {
    const dir = temp();
    const { page, screencast } = fakePage({ viewport: { width: 401, height: 301 } });
    const stop = await recordFrames(as(page), { x: 0, y: 0, width: 401, height: 301 }, dir);
    expect(screencast.start).toHaveBeenCalledWith(expect.objectContaining({ size: { width: 400, height: 300 } }));
    await vi.advanceTimersByTimeAsync(20);
    await stop();
    expect(readFileSync(path.join(dir, 'crop.txt'), 'utf8')).toBe('crop=400:300:0:0');
  });

  it('crops by the size the first frame came at, whatever the later ones say', async () => {
    const dir = temp();
    const { page } = fakePage({
      sizeAt: (n) => (n === 0 ? { width: 402, height: 874 } : { width: 100, height: 100 }),
      viewport: { width: 402, height: 874 },
      dpr: 2,
    });
    const stop = await recordFrames(as(page), { x: 0, y: 80, width: 402, height: 400 }, dir);
    await vi.advanceTimersByTimeAsync(40);
    await stop();
    expect(readFileSync(path.join(dir, 'crop.txt'), 'utf8')).toBe('crop=402:400:0:80');
  });

  it('records into a folder that does not exist yet, parents and all, and empties one with folders in it', async () => {
    const root = temp();
    const nested = path.join(root, 'a', 'b', 'frames');
    const { page } = fakePage();
    const stop = await recordFrames(as(page), { x: 0, y: 0, width: 10, height: 10 }, nested);
    await vi.advanceTimersByTimeAsync(20);
    await stop();
    expect(readdirSync(nested)).toContain('frames.ffconcat');

    const again = path.join(root, 'again');
    mkdirSync(path.join(again, 'old-folder'), { recursive: true });
    writeFileSync(path.join(again, 'old-folder', 'x.jpg'), 'old');
    const second = fakePage();
    const stopAgain = await recordFrames(as(second.page), { x: 0, y: 0, width: 10, height: 10 }, again);
    await vi.advanceTimersByTimeAsync(20);
    await stopAgain();
    expect(readdirSync(again)).not.toContain('old-folder');
  });

  it('shows a long still for the time the page was still plus one frame of the rate asked', async () => {
    const dir = temp();
    const t0 = Date.now();
    const { page } = fakePage({
      stamps: (n) => t0 + n * 3000,
      ticks: [
        { t: t0 + 1000, moving: false },
        { t: t0 + 2000, moving: true },
      ],
    });
    const stop = await recordFrames(as(page), { x: 0, y: 0, width: 10, height: 10 }, dir, {
      fps: 2,
      holds: { lead: 5000, tail: 5000 },
    });
    await vi.advanceTimersByTimeAsync(30);
    await stop();
    const list = readFileSync(path.join(dir, 'frames.ffconcat'), 'utf8');
    // 1000 ms still, and one frame at 2 a second (500 ms), of the 3000 on screen.
    expect(list).toContain(`file '${frameName(0)}'\noption framerate 100\nduration 1.500\n`);
  });

  it('crops by the size frames came at, when that isn’t the size asked for', async () => {
    const dir = temp();
    const { page } = fakePage({
      size: { width: 402, height: 874 },
      viewport: { width: 402, height: 874 },
      dpr: 2,
    });
    const stop = await recordFrames(as(page), { x: 0, y: 80, width: 402, height: 400 }, dir);
    await vi.advanceTimersByTimeAsync(20);
    await stop();
    expect(readFileSync(path.join(dir, 'crop.txt'), 'utf8')).toBe('crop=402:400:0:80');
  });

  it('goes by when frames arrive if they’re stamped on another clock', async () => {
    const dir = temp();
    const { page } = fakePage({ stamps: (n) => 5000 + n * 20 });
    const stop = await recordFrames(as(page), { x: 0, y: 0, width: 10, height: 10 }, dir);
    await vi.advanceTimersByTimeAsync(60);
    const { stills, seconds } = await stop();
    expect(stills).toBeGreaterThan(0);
    expect(seconds).toBeLessThan(5);
    const durations = [...readFileSync(path.join(dir, 'frames.ffconcat'), 'utf8').matchAll(/duration ([\d.]+)/g)].map(
      (m) => Number(m[1]),
    );
    for (const d of durations) expect(d).toBeLessThan(2);
    // Placed by arrival, so no closing hold from a stale stamp.
    expect(durations.at(-1)).toBeLessThan(0.5);
  });

  it('warns when the pointer rested outside the clip, from the moves the overlay kept', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      const { page } = fakePage({ moves: [{ x: 950, y: 10, t: Date.now() - 5000 }] });
      const stop = await recordFrames(as(page), { x: 0, y: 0, width: 900, height: 400 }, temp());
      await vi.advanceTimersByTimeAsync(600);
      const { rests } = await stop();
      expect(rests).toHaveLength(1);
      expect(rests[0]).toMatchObject({ x: 950, y: 10, at: 0 });
      expect(warn).toHaveBeenCalledWith(
        expect.stringMatching(/^pr-gif: the pointer rested out of shot at \(950, 10\)/),
      );
    } finally {
      warn.mockRestore();
    }
  });

  it("still finishes when the page can't be asked anything any more", async () => {
    const { page } = fakePage({ evaluateFails: true });
    const stop = await recordFrames(as(page), { x: 0, y: 0, width: 10, height: 10 }, temp());
    await vi.advanceTimersByTimeAsync(20);
    const { stills, rests } = await stop();
    expect(stills).toBeGreaterThan(0);
    expect(rests).toEqual([]);
  });

  it("says what to update when the app's Playwright has no page.screencast", async () => {
    const { page } = fakePage({ noScreencast: true });
    await expect(recordFrames(as(page), { x: 0, y: 0, width: 10, height: 10 }, temp())).rejects.toThrow(
      "which the app's Playwright lacks: update it",
    );
  });

  it('stops only once a frame painted after the last repaint has come', async () => {
    const { page, screencast } = fakePage();
    const stop = await recordFrames(as(page), { x: 0, y: 0, width: 10, height: 10 }, temp());
    await vi.advanceTimersByTimeAsync(20);
    const { evaluate } = page;
    page.evaluate = vi.fn((script: string) => (script === REPAINT ? Promise.resolve(true) : evaluate(script)));
    const stopping = stop();
    await vi.advanceTimersByTimeAsync(1);
    expect(screencast.stop).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(20);
    await stopping;
    expect(screencast.stop).toHaveBeenCalled();
  });

  it("shows the repaint's picture as the last one, without a frame of its own", async () => {
    const dir = temp();
    const { page, sent } = fakePage({ stamps: (n) => 1_700_000_000_000 + n * 100 });
    const stop = await recordFrames(as(page), { x: 0, y: 0, width: 10, height: 10 }, dir);
    await vi.advanceTimersByTimeAsync(20);
    const { evaluate } = page;
    page.evaluate = vi.fn((script: string) => (script === REPAINT ? Promise.resolve(true) : evaluate(script)));
    const before = sent();
    const stopping = stop();
    await vi.advanceTimersByTimeAsync(20);
    const { stills } = await stopping;
    expect(stills).toBe(before);
    expect(frameText(dir, before - 1)).toBe(`frame ${before}`);
  });

  it('warns, and stops, when the repaint never sends a frame', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      // Every frame stamped before the repaint was asked for.
      const painted = Date.now() - 2000;
      const { page, screencast } = fakePage({ stamps: () => painted });
      const stop = await recordFrames(as(page), { x: 0, y: 0, width: 10, height: 10 }, temp());
      await vi.advanceTimersByTimeAsync(20);
      const { evaluate } = page;
      page.evaluate = vi.fn((script: string) => (script === REPAINT ? Promise.resolve(true) : evaluate(script)));
      const stopping = stop();
      await vi.advanceTimersByTimeAsync(LAST_FRAME_MS);
      await stopping;
      expect(warn).toHaveBeenCalledWith("pr-gif: the last frame didn't come in 5 s");
      expect(screencast.stop).toHaveBeenCalled();
    } finally {
      warn.mockRestore();
    }
  });

  it('repaints by adding a dot to the overlay, if there is one', () => {
    const check = () => pageFunction(`return ${REPAINT}`)() as boolean;
    expect(check()).toBe(false);
    const layer = document.createElement('div');
    layer.id = 'pr-gif-pointer';
    document.body.append(layer);
    try {
      expect(check()).toBe(true);
      expect(layer.children).toHaveLength(1);
    } finally {
      layer.remove();
    }
  });

  it('gives up on a screencast that sends nothing, still stopping it', async () => {
    const { page, screencast } = fakePage({ silent: true });
    const stop = await recordFrames(as(page), { x: 0, y: 0, width: 10, height: 10 }, temp());
    const failed = expect(stop()).rejects.toThrow('recordFrames: no frame came in 5 s');
    await vi.advanceTimersByTimeAsync(FIRST_FRAME_MS);
    await failed;
    expect(screencast.stop).toHaveBeenCalled();
  });
});
