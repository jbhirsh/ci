// Records a page for a GIF, with the overlay drawn in, in WebKit. Playwright's
// screencast sends a stamped JPEG per repaint, giving 15-25 fps where
// screenshots managed 2-5. Its video recorder needs its own ffmpeg, so system
// ffmpeg joins frames (ffmpeg.ts).

import { createHash } from 'node:crypto';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { KEY_LABEL, OVERLAY_SCRIPT } from './overlay.ts';
import {
  HOLDS,
  concatList,
  cropFilter,
  frameName,
  jpegSize,
  pageKeyLabel,
  restsOutside,
  thinner,
  timeline,
} from './timeline.ts';
import type { Clip, Holds, Move, Rest, Shot, Tick } from './timeline.ts';

/** A frame of Playwright's page.screencast. */
export type ScreencastFrame = {
  /** the JPEG */
  data: Buffer;
  /** when it was painted, in ms since the epoch */
  timestamp: number;
};

/** What recordFrames needs of Playwright's page.screencast. */
export type Screencast = {
  start: (options: {
    onFrame: (frame: ScreencastFrame) => void;
    size: { width: number; height: number };
    quality: number;
  }) => Promise<unknown>;
  stop: () => Promise<void>;
};

/** What recordFrames needs of a Playwright page: a page passes as is. */
export type Recordable = {
  /** undefined in a Playwright before it had one */
  screencast: Screencast | undefined;
  viewportSize: () => { width: number; height: number } | null;
  evaluate: (script: string) => Promise<unknown>;
  on: (event: 'domcontentloaded', listener: () => unknown) => unknown;
  off: (event: 'domcontentloaded', listener: () => unknown) => unknown;
};

/** A recording: frames sent, GIF frames, duration, and where the pointer rested out of shot. */
export type Recording = {
  sent: number;
  stills: number;
  seconds: number;
  rests: Rest[];
};

/** How long recordFrames waits for the screencast's first frame. */
export const FIRST_FRAME_MS = 5000;

/** Playwright's default JPEG quality, named so it can't change under us. GIF's 256 colors lose far more than q90 does. */
export const QUALITY = 90;

/**
 * Draws pointer and keys on every page `context` opens afterwards. Call once, before the first load, as Playwright
 * refuses a binding name twice.
 */
export async function showPointer(context: {
  exposeBinding(name: string, binding: (source: unknown, sent: unknown) => unknown): Promise<unknown>;
  addInitScript(script: { content: string }): Promise<unknown>;
}) {
  await context.exposeBinding(KEY_LABEL, (_, sent) => pageKeyLabel(sent));
  await context.addInitScript({ content: OVERLAY_SCRIPT });
}

/**
 * Waits up to `timeout` ms for pictures in view to load or fail, so recordings don't open on blank cards. Ones
 * with no src don't count; lazy ones in view do. Warns rather than fails.
 *
 * @returns whether they had
 */
export async function waitForPictures(
  page: {
    waitForFunction(script: string, arg: undefined, options: { timeout: number }): Promise<unknown>;
    isClosed(): boolean;
  },
  timeout = 20_000,
): Promise<boolean> {
  try {
    await page.waitForFunction(PICTURES_LOADED, undefined, { timeout });
    return true;
  } catch {
    if (!page.isClosed()) {
      console.warn(`pr-gif: some pictures in view hadn't loaded after ${timeout / 1000} s`);
    }
    return false;
  }
}

/** The check waitForPictures runs in the page. */
export const PICTURES_LOADED = `[...document.images].every((img) => {
  const box = img.getBoundingClientRect();
  const inView = box.bottom > 0 && box.top < innerHeight && box.width > 0;
  return !inView || !img.getAttribute('src') || img.complete;
})`;

/**
 * Offset from frame stamps to our clock. Stamps over 10 s off are replaced by arrival time.
 *
 * @param stampMs the first frame's stamp, in ms
 * @param now when it arrived, ms since the epoch
 */
export function clockOffset(stampMs: number, now: number) {
  return Math.abs(now - stampMs) > 10_000 ? now - stampMs : 0;
}

// The screencast needs a size (viewport times devicePixelRatio) or fits 800 px. Its stamps run tens of ms
// late, so stalls may cut slightly off. WebKit ignores fps, so the thinner caps it.

/**
 * Records `clip` (CSS pixels) into `dir`, emptied first, until the returned function is called; throws if no frame
 * by FIRST_FRAME_MS. Writes frames thinned to `fps`, `frames.ffconcat` and `crop.txt`. Warns if the pointer rested
 * outside the clip.
 */
export async function recordFrames(
  page: Recordable,
  clip: Clip,
  dir: string,
  { fps = 15, holds = HOLDS }: { fps?: number; holds?: Holds } = {},
): Promise<() => Promise<Recording>> {
  const { screencast } = page;
  if (!screencast) {
    throw new Error("pr-gif records with page.screencast, which the app's Playwright lacks: update it");
  }
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir, { recursive: true });
  const start = Date.now();
  const shots: Shot[] = [];
  const thin: ReturnType<typeof thinner<{ at: number; image: Buffer }>> = thinner(1000 / fps);
  let sent = 0;
  let offset: number | null = null;
  let first: () => void = () => {};
  const firstFrame: Promise<void> = new Promise((done) => (first = done));
  const keep = (frame: { at: number; image: Buffer } | null) => {
    if (!frame) return;
    const file = frameName(shots.length);
    writeFileSync(path.join(dir, file), frame.image);
    shots.push({ file, at: frame.at, hash: createHash('sha1').update(frame.image).digest('hex') });
  };
  // cli.ts opens every page with a viewport.
  const viewport = page.viewportSize() as { width: number; height: number };
  const density = Number(await page.evaluate('devicePixelRatio'));
  // Playwright rounds the size down to even pixels, so it's asked for what
  // it would round to.
  const even = (n: number) => Math.floor(n * density) & ~1;
  const size = { width: even(viewport.width), height: even(viewport.height) };
  // What was asked for, until the first frame says what came: crop.txt has
  // to cut the frames as they are.
  let frame: { width: number; height: number } = size;
  const onFrame = ({ data, timestamp }: ScreencastFrame) => {
    const now = Date.now();
    if (sent === 0) frame = jpegSize(data) ?? size;
    sent++;
    offset ??= clockOffset(timestamp, now);
    keep(thin.push({ at: timestamp + offset, image: data }));
    first();
  };
  // For key labels and ticks, set on each page a scenario loads.
  const setClip = () => page.evaluate(`window.__prGifClip = ${JSON.stringify(clip)}`).catch(() => {});
  page.on('domcontentloaded', setClip);
  await setClip();
  await screencast.start({ onFrame, size, quality: QUALITY });
  return async () => {
    try {
      await Promise.race([
        firstFrame,
        new Promise((_, failed) =>
          setTimeout(
            () => failed(new Error(`recordFrames: no frame came in ${FIRST_FRAME_MS / 1000} s`)),
            FIRST_FRAME_MS,
          ).unref(),
        ),
      ]);
    } finally {
      await screencast.stop().catch(() => {});
      page.off('domcontentloaded', setClip);
    }
    const end = Date.now();
    keep(thin.flush());
    await page.evaluate('delete window.__prGifClip').catch(() => {});
    const ticks = ((await page.evaluate('window.__prGifTicks || []').catch(() => [])) ?? []) as Tick[];
    const stills = timeline(shots, end, holds, { ticks, frame: 1000 / fps });
    writeFileSync(path.join(dir, 'frames.ffconcat'), concatList(stills));
    writeFileSync(path.join(dir, 'crop.txt'), cropFilter(clip, frame, viewport));
    const moves = ((await page.evaluate('window.__prGifMoves || []').catch(() => [])) ?? []) as Move[];
    const rests = restsOutside(moves, clip, start, end);
    for (const r of rests) {
      console.warn(
        `pr-gif: the pointer rested out of shot at (${r.x}, ${r.y}) for ${r.ms} ms, ${r.at} ms in; keep it inside the clip`,
      );
    }
    return { sent, stills: stills.length, seconds: (end - start) / 1000, rests };
  };
}
