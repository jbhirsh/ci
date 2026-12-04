// The colour maths behind the review page's contrast picker (ci#250): the WCAG ratio of two
// colours, and the options a person is offered to fix a text that is hard to read. Pure, so the
// page script's copy of it (page-client.ts) can be held to it by test.
//
// A faded text (an opacity below 1 on it or above it, or a colour with alpha) is offered first at
// the dimmest opacity that still reaches the ratio, then two stronger steps; a text at full
// strength is offered colours from the lightest that reaches it, moving toward black or white (the
// side that contrasts more with the background), then two stronger steps.

export type Rgb = [number, number, number];

export const toRgb = (hex: string): Rgb => {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex.trim());
  if (!m) throw new Error(`not a colour: ${hex}`);
  const n = parseInt(m[1], 16);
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
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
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
  return toHex(a.map((v, i) => v * (1 - t) + b[i] * t));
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
 * What to offer for a text of colour `fg` on `bg` that needs `need` to 1.
 *
 * @param fade the text's opacity as drawn (1 when it is at full strength)
 * @returns three options, the weakest that passes first; empty when no colour can reach it
 */
export function options(fg: string, bg: string, need: number, fade: number): Option[] {
  const out: Option[] = [];
  if (fade < 1) {
    const at = (t: number) => mix(bg, fg, t);
    const k = firstStep(at, bg, need);
    if (k !== null)
      for (const s of spread(k)) {
        const hex = at(s / STEPS);
        out.push({ hex, ratio: ratio(hex, bg), opacity: Math.round((s / STEPS) * 100) / 100 });
      }
    return out;
  }
  const end = luminance(bg) > 0.18 ? '#000000' : '#ffffff';
  const at = (t: number) => mix(fg, end, t);
  const k = firstStep(at, bg, need);
  if (k === null) return out;
  for (const s of spread(k)) {
    const hex = at(s / STEPS);
    out.push({ hex, ratio: ratio(hex, bg) });
  }
  return out;
}
