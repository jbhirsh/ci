// The pure half of videos.ts: recorded videos (sift's iOS Simulator) to GIFs.
//
// - Real speed, variable frame timing.
// - Waits are cut, keeping time around each drawn touch ring.
// - Idle ends trimmed; no forced hold, which freezes playback clocks.
// - Lanczos for crisp text, one palette.

import { PALETTE } from './ffmpeg.ts';
import { must } from '../lib/must.ts';

export const LEAD_S = 0.5;
export const TAIL_S = 1;
/** How close a recorded pixel must be to the ring's colour to count (see ringPixels). */
export const RING_TOLERANCE = 28;
/** A frame shows a touch once this many ring pixels show, at 1/3 scale. */
export const RING_MIN_PIXELS = 30;
/** Kept before a touch, and after it (to see what it did). */
export const TOUCH_LEAD_S = 0.4;
export const TOUCH_AFTER_S = 1.2;
/** Kept after the last touch: the end holds a moment before the loop. */
export const END_HOLD_S = 1.5;
/** Touch frames closer than this are one touch (a drag, a ring fading). */
export const TOUCH_JOIN_S = 0.5;
/** A wait shorter than this between kept stretches isn't worth a cut. */
export const MIN_CUT_S = 0.6;

/** A stretch of a video, in seconds. */
export type Window = {
  start: number;
  end: number;
};

export type GifOptions = {
  width: number;
  fps: number;
};

const round3 = (n: number) => Math.round(n * 1000) / 1000;

/** Times (s) of frames mpdecimate kept, from `showinfo` stderr. */
export function keptTimes(stderr: string) {
  return [...stderr.matchAll(/Parsed_showinfo\S*\s.*?pts_time:\s*([\d.]+)/g)].map((m) => Number(m[1]));
}

/**
 * The part of the video worth keeping: from just before the first change
 * on screen to just after the last. Null when nothing ever changed.
 */
export function activeWindow(
  times: readonly number[],
  duration: number,
  lead: number = LEAD_S,
  tail: number = TAIL_S,
): Window | null {
  // The first kept frame is the opening still, not a change.
  const changes = times.slice(1);
  if (changes.length === 0) return null;
  const start = Math.max(0, must(changes[0]) - lead);
  const end = Math.min(duration, must(changes[changes.length - 1]) + tail);
  return end > start ? { start: round3(start), end: round3(end) } : null;
}

/** How long (cs) to hold the last frame: GIF timing comes from the next frame, so ffmpeg's -final_delay is needed. */
export function finalDelayCs(lastChange: number, end: number) {
  return Math.max(0, Math.round((end - lastChange) * 100));
}

/**
 * The last change on screen inside a window, relative to its start.
 */
export function lastChangeIn(times: readonly number[], window: Window) {
  const inside = times.slice(1).filter((t) => t >= window.start && t <= window.end);
  return round3(must(inside.length > 0 ? inside[inside.length - 1] : window.start) - window.start);
}

/**
 * The colour a `#rrggbb` setting names, as [r, g, b].
 */
export function parseColor(hex: string): [number, number, number] {
  const match = /^#?([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(hex);
  if (!match) throw new Error(`not a #rrggbb colour: ${hex}`);
  return [parseInt(must(match[1]), 16), parseInt(must(match[2]), 16), parseInt(must(match[3]), 16)];
}

/**
 * Pixels within `tolerance` of the ring color. sift's ring (#E11D48) and Remove red (#FF3B30) are about 48 apart;
 * 28 excludes red despite compression.
 */
export function ringPixels(
  rgb: Uint8Array,
  ring: readonly [number, number, number],
  tolerance: number = RING_TOLERANCE,
) {
  const [r, g, b] = ring;
  const limit = tolerance * tolerance;
  let count = 0;
  for (let i = 0; i + 2 < rgb.length; i += 3) {
    const dr = must(rgb[i]) - r;
    const dg = must(rgb[i + 1]) - g;
    const db = must(rgb[i + 2]) - b;
    if (dr * dr + dg * dg + db * db < limit) count += 1;
  }
  return count;
}

/**
 * The stretches of the video where a touch shows, from each frame's ring count.
 */
export function touchSpans(
  times: readonly number[],
  counts: readonly number[],
  minPixels: number = RING_MIN_PIXELS,
): Window[] {
  const spans: Window[] = [];
  times.forEach((t, i) => {
    if (must(counts[i]) < minPixels) return;
    const last = spans[spans.length - 1];
    if (last && t - last.end <= TOUCH_JOIN_S) last.end = t;
    else spans.push({ start: t, end: t });
  });
  return spans;
}

/** Stretches to keep around touches, joining waits under MIN_CUT_S. Null if no touch. */
export function keptStretches(spans: readonly Window[], duration: number): Window[] | null {
  if (spans.length === 0) return null;
  const kept: Window[] = [];
  spans.forEach((span, i) => {
    const after = i === spans.length - 1 ? END_HOLD_S : TOUCH_AFTER_S;
    const next = {
      start: Math.max(0, span.start - TOUCH_LEAD_S),
      end: Math.min(duration, span.end + after),
    };
    const last = kept[kept.length - 1];
    if (last && next.start - last.end < MIN_CUT_S) last.end = Math.max(last.end, next.end);
    else kept.push(next);
  });
  return kept.map((w) => ({ start: round3(w.start), end: round3(w.end) }));
}

/**
 * A filter joining input 0's kept stretches into [cut]. Simulators record only changes, so make each a steady rate
 * first, or still time is lost.
 */
export function cutFilter(stretches: readonly Window[]) {
  const parts = stretches.map((w, i) => `[0:v]fps=30,trim=start=${w.start}:end=${w.end},setpts=PTS-STARTPTS[s${i}]`);
  const inputs = stretches.map((_, i) => `[s${i}]`).join('');
  return `${parts.join(';')};${inputs}concat=n=${stretches.length}:v=1:a=0[cut]`;
}

/**
 * One video to one GIF: real timing, still frames dropped, scaled sharp.
 */
export function gifFilter({ width, fps }: GifOptions) {
  return `fps=${fps},mpdecimate,scale=${width}:-1:flags=lanczos,${PALETTE}`;
}

/**
 * A label drawn across the top of a side of the side-by-side GIF.
 */
function label(text: string, fontfile: string | null) {
  const font = fontfile ? `fontfile='${fontfile.replace(/'/g, "'\\''")}':` : '';
  return `drawtext=${font}text='${text}':fontsize=22:fontcolor=white:box=1:boxcolor=black@0.55:boxborderw=8:x=(w-text_w)/2:y=12`;
}

/**
 * Labelled side by side, in step: each cut to its window, shorter one holding its last frame. Both fit the taller
 * `aspect`, as hstack needs equal heights.
 */
export function videoSideBySideFilter(
  { width, fps }: GifOptions,
  before: Window,
  after: Window,
  fontfile: string | null,
  aspect: number,
) {
  const half = Math.round(width / 2);
  const height = 2 * Math.round((half * aspect) / 2);
  const length = (w: Window) => w.end - w.start;
  const longest = Math.max(length(before), length(after));
  const side = (input: number, w: Window, text: string, out: string) =>
    `[${input}:v]trim=start=${w.start}:end=${w.end},setpts=PTS-STARTPTS,fps=${fps},` +
    `scale=${half}:${height}:force_original_aspect_ratio=decrease:flags=lanczos,` +
    `pad=${half}:${height}:(ow-iw)/2:(oh-ih)/2,${label(text, fontfile)},` +
    `tpad=stop_mode=clone:stop_duration=${round3(longest - length(w))}[${out}]`;
  return [
    side(0, before, 'Before', 'l'),
    side(1, after, 'After', 'r'),
    `[l][r]hstack=inputs=2,mpdecimate,${PALETTE}`,
  ].join(';');
}
