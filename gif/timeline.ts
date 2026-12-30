// The pure half of the web recorder (record.ts): GIF timeline, pointer-outside
// detection and key names. Unit tested.

/** The part of the viewport recorded, in CSS pixels. */
import { must } from '../lib/must.ts';

export type Clip = {
  x: number;
  y: number;
  width: number;
  height: number;
};

/** A frame kept while recording: its file, when it was painted (ms), and a hash of its pixels. */
export type Shot = {
  file: string;
  at: number;
  hash: string;
};

/** A frame of the GIF and how long it shows, in ms. */
export type Still = {
  file: string;
  ms: number;
};

/** The most the GIF dwells on its first and last frames, in ms. */
export type Holds = {
  lead: number;
  tail: number;
};

/** An animation frame the overlay saw: when (ms), and whether anything in shot moved. */
export type Tick = {
  t: number;
  moving: boolean;
};

/** A pointer position the overlay saw, at a time in ms. */
export type Move = {
  x: number;
  y: number;
  t: number;
};

/** A stretch of the recording with the pointer still, outside the clip. */
export type Rest = {
  x: number;
  y: number;
  /** ms from the start of the recording */
  at: number;
  ms: number;
};

export const HOLDS: Holds = { lead: 500, tail: 1500 };

// Browsers show a GIF frame under 20 ms for 100 ms, stalling the clip. GIF
// delays are whole hundredths.
const MIN_MS = 20;
const TICK = 10;

/** How long the page was still from `from` to `to`, by its ticks. Undefined when no tick falls inside. */
export function stillTime(ticks: readonly Tick[], from: number, to: number): number | undefined {
  let still = 0;
  let previous = from;
  let seen = false;
  for (const { t, moving } of ticks) {
    if (t <= from) continue;
    if (t > to) break;
    if (!moving) still += t - previous;
    previous = t;
    seen = true;
  }
  return seen ? still : undefined;
}

/**
 * GIF frames, each shown until the next was painted. A stall (over twice
 * `frame`) shows only its ticks' still time plus one `frame`. First and last
 * cap at `lead` and `tail`; none under 20 ms. `end` is when recording stopped.
 */
export function timeline(
  shots: readonly Shot[],
  end: number,
  holds: Holds = HOLDS,
  { ticks = [], frame = 1000 / 15 }: { ticks?: readonly Tick[]; frame?: number } = {},
): Still[] {
  const runs: { file: string; hash: string; ms: number }[] = [];
  shots.forEach((shot, i) => {
    const until = i + 1 < shots.length ? must(shots[i + 1]).at : end;
    let ms = until - shot.at;
    const still = ms > 2 * frame ? stillTime(ticks, shot.at, until) : undefined;
    if (still !== undefined) ms = Math.min(ms, still + frame);
    const run = runs.at(-1);
    if (run?.hash === shot.hash) run.ms += ms;
    else runs.push({ file: shot.file, hash: shot.hash, ms });
  });
  return runs.map((run, i) => {
    let ms = run.ms;
    if (i === runs.length - 1) ms = Math.min(ms, holds.tail);
    else if (i === 0) ms = Math.min(ms, holds.lead);
    return { file: run.file, ms: Math.max(MIN_MS, Math.round(ms / TICK) * TICK) };
  });
}

/**
 * Thins to about one frame per `gap` ms. A frame staying `gap` is kept, so a
 * settling one isn't lost. One painted no later than the last is dropped, or
 * it flicks back. push() returns kept frames; flush() the last.
 */
export function thinner<F extends { at: number }>(gap = 40): { push(frame: F): F | null; flush(): F | null } {
  let pending: F | null = null;
  let kept = -Infinity;
  const decide = (next: number) => {
    const frame = pending;
    if (!frame || (next - frame.at < gap && frame.at - kept < gap)) return null;
    kept = frame.at;
    return frame;
  };
  return {
    push(frame) {
      if (pending && frame.at <= pending.at) return null;
      const done = decide(frame.at);
      pending = frame;
      return done;
    },
    flush() {
      const done = decide(Infinity);
      pending = null;
      return done;
    },
  };
}

/**
 * A kept frame's file name: f0000.jpg, f0001.jpg, … (the screencast's
 * JPEGs).
 */
export function frameName(n: number) {
  return `f${String(n).padStart(4, '0')}.jpg`;
}

/**
 * An ffmpeg concat list with per-frame durations. Images read at 100 fps, or durations snap to 40 ms. The last is
 * listed twice, as its duration is ignored.
 */
export function concatList(stills: readonly Still[]) {
  const lines = ['ffconcat version 1.0'];
  const file = (name: string) => [`file '${name}'`, 'option framerate 100'];
  for (const { file: name, ms } of stills) {
    lines.push(...file(name), `duration ${(ms / 1000).toFixed(3)}`);
  }
  const last = stills.at(-1);
  if (last) lines.push(...file(last.file));
  return `${lines.join('\n')}\n`;
}

/** What a marker is, by what follows it. */
function kindOf(marker: number): 'fill' | 'bare' | 'end' | 'frame' | 'segment' {
  // Fill bytes before a marker.
  if (marker === 0xff) return 'fill';
  // Markers with no length: TEM, the restart markers; the image data
  // starts after SOS, where no header can come.
  if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) return 'bare';
  if (marker === 0xda || marker === 0xd9) return 'end';
  // SOF0-SOF15, but for DHT (c4), JPG (c8) and DAC (cc).
  return marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker) ? 'frame' : 'segment';
}

/**
 * A JPEG's size in pixels, from its first frame header (SOF), or null for
 * bytes that hold none. Segments are skipped by their lengths, so a
 * thumbnail's or a comment's bytes can't be read as the header.
 */
export function jpegSize(jpeg: Uint8Array): { width: number; height: number } | null {
  const view = new DataView(jpeg.buffer, jpeg.byteOffset, jpeg.byteLength);
  if (jpeg.length < 2 || view.getUint16(0) !== 0xffd8) return null;
  let at = 2;
  while (at + 4 <= jpeg.length) {
    if (jpeg[at] !== 0xff) return null;
    const kind = kindOf(must(jpeg[at + 1]));
    if (kind === 'end') return null;
    if (kind === 'fill') at += 1;
    else if (kind === 'bare') at += 2;
    else if (kind === 'frame') return frameSize(view, at);
    else at += 2 + view.getUint16(at + 2);
  }
  return null;
}

/** The size in the frame header at `at`, or null when it is cut short. */
function frameSize(view: DataView, at: number) {
  if (at + 9 > view.byteLength || view.getUint16(at + 2) < 7) return null;
  return { width: view.getUint16(at + 7), height: view.getUint16(at + 5) };
}

/** The ffmpeg crop for `clip` from a `frame` of `viewport`, per-axis scale, never past the edge (ffmpeg refuses). */
export function cropFilter(
  clip: Clip,
  frame: { width: number; height: number },
  viewport: { width: number; height: number },
) {
  const sx = frame.width / viewport.width;
  const sy = frame.height / viewport.height;
  const x = Math.round(clip.x * sx);
  const y = Math.round(clip.y * sy);
  const width = Math.min(Math.round(clip.width * sx), frame.width - x);
  const height = Math.min(Math.round(clip.height * sy), frame.height - y);
  return `crop=${width}:${height}:${x}:${y}`;
}

/** The even-pixel height of a `crop` frame scaled to `width`. */
export function scaledHeight(crop: string, width: number) {
  const [w, h] = crop.replace('crop=', '').split(':').map(Number);
  return Math.max(2, Math.round((must(h) * width) / must(w) / 2) * 2);
}

/** Rests outside the clip of at least `min` ms. Before its first move, the pointer doesn't count. */
export function restsOutside(moves: readonly Move[], clip: Clip, start: number, end: number, min = 500): Rest[] {
  const inside = ({ x, y }: Move) =>
    x >= clip.x && x <= clip.x + clip.width && y >= clip.y && y <= clip.y + clip.height;
  const rests: Rest[] = [];
  moves.forEach((move, i) => {
    const from = Math.max(move.t, start);
    const to = Math.min(i + 1 < moves.length ? must(moves[i + 1]).t : end, end);
    if (to - from >= min && !inside(move)) {
      rests.push({ x: move.x, y: move.y, at: from - start, ms: to - from });
    }
  });
  return rests;
}

/** The parts of a keydown the overlay names. */
export type KeyPress = {
  key: string;
  shiftKey: boolean;
  ctrlKey: boolean;
  altKey: boolean;
  metaKey: boolean;
};

/**
 * The overlay's key label: "Tab", "Shift+Tab", "→", "c", "C", "Ctrl+Shift+K". Alone, a character shows Shift
 * itself; in shortcuts it's named. Lone modifiers name nothing.
 */
export function keyLabel(e: KeyPress): string | null {
  const names: Record<string, string> = {
    ' ': 'Space',
    ArrowLeft: '←',
    ArrowRight: '→',
    ArrowUp: '↑',
    ArrowDown: '↓',
    Escape: 'Esc',
  };
  if (['Shift', 'Control', 'Alt', 'Meta'].includes(e.key)) return null;
  const printable = e.key.length === 1 && e.key !== ' ';
  const chord = e.ctrlKey || e.altKey || e.metaKey;
  const mods = [
    e.ctrlKey && 'Ctrl',
    e.altKey && 'Alt',
    e.metaKey && 'Meta',
    e.shiftKey && (chord || !printable) && 'Shift',
  ].filter(Boolean);
  const name = names[e.key] ?? (printable && chord ? e.key.toUpperCase() : e.key);
  return [...mods, name].join('+');
}

/** keyLabel for what the page sent, or null. Any page code can call the binding with anything. */
export function pageKeyLabel(sent: unknown): string | null {
  const { key, shiftKey, ctrlKey, altKey, metaKey } = Object(sent) as Partial<Record<keyof KeyPress, unknown>>;
  return typeof key === 'string' &&
    typeof shiftKey === 'boolean' &&
    typeof ctrlKey === 'boolean' &&
    typeof altKey === 'boolean' &&
    typeof metaKey === 'boolean'
    ? keyLabel({ key, shiftKey, ctrlKey, altKey, metaKey })
    : null;
}
