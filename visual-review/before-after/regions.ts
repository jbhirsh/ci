// Where two screenshots differ, as boxes the before-and-after page draws outlines at.

import type { Image, Pixels } from '../../lib/pixels.ts';

export type Box = { x: number; y: number; w: number; h: number };

/** The grid changed pixels are gathered on: pixels this close are one place. */
const CELL = 8;
/** The room an outline leaves round what changed. */
const PAD = 6;
/** Outlines nearer than this are one: many small ones side by side read as noise. */
const GAP = 24;

/**
 * The places that differ, or none when the two differ in size (the whole screen changed then).
 */
export function changedBoxes(before: Image, after: Image, pixels: Pick<Pixels, 'match'>): Box[] {
  const { width, height } = after;
  if (before.width !== width || before.height !== height) return [];
  const painted = new Uint8Array(width * height * 4);
  pixels.match(before.data, after.data, painted, width, height, { threshold: 0.1, diffMask: true });
  // each cell's own changed extent, so a box hugs the pixels, not the grid
  const cells = new Map<string, [number, number, number, number]>();
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      if (painted[(y * width + x) * 4 + 3] === 0) continue;
      const k = [x, y].map((at) => Math.floor(at / CELL)).join();
      const [x0, y0, x1] = cells.get(k) ?? [x, y, x];
      // rows are read top down: this pixel's is the lowest so far
      cells.set(k, [Math.min(x0, x), y0, Math.max(x1, x), y]);
    }
  }
  const boxes = [...cells.values()].map(([x0, y0, x1, y1]) => {
    const x = Math.max(0, x0 - PAD);
    const y = Math.max(0, y0 - PAD);
    return { x, y, w: Math.min(width, x1 + 1 + PAD) - x, h: Math.min(height, y1 + 1 + PAD) - y };
  });
  return joined(boxes).sort((a, b) => a.y - b.y || a.x - b.x);
}

function apart(a: Box, b: Box) {
  return a.x > b.x + b.w + GAP || b.x > a.x + a.w + GAP || a.y > b.y + b.h + GAP || b.y > a.y + a.h + GAP;
}

function around(a: Box, b: Box): Box {
  const x = Math.min(a.x, b.x);
  const y = Math.min(a.y, b.y);
  return { x, y, w: Math.max(a.x + a.w, b.x + b.w) - x, h: Math.max(a.y + a.h, b.y + b.h) - y };
}

/** The boxes with every pair that overlaps, or all but, made one, until none does. */
export function joined(boxes: readonly Box[]): Box[] {
  const out: Box[] = [];
  for (let box of boxes) {
    // a box that grew can now reach one already kept
    for (let i = out.findIndex((o) => !apart(o, box)); i >= 0; i = out.findIndex((o) => !apart(o, box))) {
      box = around(out.splice(i, 1)[0], box);
    }
    out.push(box);
  }
  return out;
}
