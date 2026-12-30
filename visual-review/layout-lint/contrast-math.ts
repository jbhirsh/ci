// The color math behind the review page's contrast picker (ci#250): WCAG ratios and fix options for
// hard-to-read text. Pure, so a test holds the page script's copy (page-client.ts) to it.

import { must } from '../../lib/must.ts';

export type Rgb = [number, number, number];

export const toRgb = (hex: string): Rgb => {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex.trim());
  if (!m) throw new Error(`not a colour: ${hex}`);
  const n = parseInt(must(m[1]), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
};

export const toHex = (c: readonly number[]): string =>
  '#' +
  c
    .map((v) =>
      Math.max(0, Math.min(255, Math.round(v)))
        .toString(16)
        .padStart(2, '0'),
    )
    .join('');

/** Relative luminance (WCAG 2.x). */
export const luminance = (hex: string): number => {
  const [r, g, b] = toRgb(hex).map((v) => {
    const x = v / 255;
    return x <= 0.03928 ? x / 12.92 : Math.pow((x + 0.055) / 1.055, 2.4);
  });
  return 0.2126 * must(r) + 0.7152 * must(g) + 0.0722 * must(b);
};

/** The contrast ratio of two colours, 1 to 21, to the hundredth. */
export const ratio = (a: string, b: string): number => {
  const [x, y] = [luminance(a), luminance(b)];
  return Math.round(((Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05)) * 100) / 100;
};

/** `from` moved a share `t` (0 to 1) of the way to `to`. */
export const mix = (from: string, to: string, t: number): string => {
  const a = toRgb(from);
  const b = toRgb(to);
  return toHex(a.map((v, i) => v * (1 - t) + must(b[i]) * t));
};

export type Option = { hex: string; ratio: number; opacity?: number };

/** The number of steps from nothing to everything: a step is what the hex can tell apart. */
const STEPS = 255;

/** The smallest step (0 to 255) at which `at` reaches `need`, or null when even the last does not. */
function firstStep(at: (t: number) => string, bg: string, need: number): number | null {
  for (let k = 0; k <= STEPS; k++) if (ratio(at(k / STEPS), bg) >= need) return k;
  return null;
}

/** The step before the dimmest that passes: it does not reach the ratio (null at the first step). */
export function stepBefore(at: (t: number) => string, bg: string, need: number): string | null {
  const k = firstStep(at, bg, need);
  return k === null || k === 0 ? null : at((k - 1) / STEPS);
}

const spread = (k: number): number[] => [k, k + (STEPS - k) / 3, k + (2 * (STEPS - k)) / 3];

/**
 * Options for text `fg` on `bg` needing `need` to 1.
 * `fade` is the text's opacity as drawn (1 at full strength).
 *
 * @returns up to three options, all passing, the weakest first; empty when no color reaches it
 */
export function options(fg: string, bg: string, need: number, fade: number): Option[] {
  const out: Option[] = [];
  // Faded text gets the dimmest passing opacity, then two stronger.
  if (fade < 1) {
    const at = (t: number) => mix(bg, fg, t);
    const k = firstStep(at, bg, need);
    if (k !== null)
      for (const s of spread(k)) {
        const hex = at(s / STEPS);
        const got = ratio(hex, bg);
        // a mix between two hues can dip again, so a stronger step may no longer pass
        if (got >= need) out.push({ hex, ratio: got, opacity: Math.round((s / STEPS) * 100) / 100 });
      }
    return out;
  }
  // Full-strength text moves toward black or white, whichever contrasts more: the lightest passing
  // color, then two stronger.
  const end = luminance(bg) > 0.18 ? '#000000' : '#ffffff';
  const at = (t: number) => mix(fg, end, t);
  const k = firstStep(at, bg, need);
  if (k === null) return out;
  for (const s of spread(k)) {
    const hex = at(s / STEPS);
    const got = ratio(hex, bg);
    if (got >= need) out.push({ hex, ratio: got });
  }
  return out;
}
