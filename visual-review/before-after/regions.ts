// Where two screenshots differ, as boxes the before-and-after page draws outlines at.

import type { Image, Pixels } from '../../lib/pixels.ts';

export type Box = { x: number; y: number; w: number; h: number };

/** The grid changed pixels are gathered on: pixels this close are one place. */
const CELL = 8;
/** The room an outline leaves round what changed. */
const PAD = 6;

/**
 * The places that differ, or none when the two differ in size (the whole screen changed then).
 */
export function changedBoxes(before: Image, after: Image, pixels: Pick<Pixels, 'match'>): Box[] {
  const { width, height } = after;
  if (before.width !== width || before.height !== height) return [];
  const painted = new Uint8Array(width * height * 4);
  pixels.match(before.data, after.data, painted, width, height, { threshold: 0.1, diffMask: true });
  const cols = Math.ceil(width / CELL);
  const rows = Math.ceil(height / CELL);
  // each cell's own changed extent, so a box hugs the pixels, not the grid
  const cells = new Map<number, [number, number, number, number]>();
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      if (painted[(y * width + x) * 4 + 3] === 0) continue;
      const k = Math.floor(y / CELL) * cols + Math.floor(x / CELL);
      const c = cells.get(k);
      if (!c) cells.set(k, [x, y, x, y]);
      else cells.set(k, [Math.min(c[0], x), c[1], Math.max(c[2], x), y]);
    }
  }
  const boxes: Box[] = [];
  const seen = new Set<number>();
  for (const start of cells.keys()) {
    if (seen.has(start)) continue;
    seen.add(start);
    const queue = [start];
    let [x0, y0, x1, y1] = [width, height, 0, 0];
    for (const k of queue) {
      const [a, b, c, d] = cells.get(k) as [number, number, number, number];
      [x0, y0, x1, y1] = [Math.min(x0, a), Math.min(y0, b), Math.max(x1, c), Math.max(y1, d)];
      const cx = k % cols;
      const cy = Math.floor(k / cols);
      // cells up to two apart join, as outlines that near would overlap
      for (let dy = -2; dy <= 2; dy++) {
        for (let dx = -2; dx <= 2; dx++) {
          const nx = cx + dx;
          const ny = cy + dy;
          const n = ny * cols + nx;
          if (nx < 0 || nx >= cols || ny < 0 || ny >= rows || !cells.has(n) || seen.has(n)) continue;
          seen.add(n);
          queue.push(n);
        }
      }
    }
    const x = Math.max(0, x0 - PAD);
    const y = Math.max(0, y0 - PAD);
    boxes.push({ x, y, w: Math.min(width, x1 + 1 + PAD) - x, h: Math.min(height, y1 + 1 + PAD) - y });
  }
  return boxes.sort((a, b) => a.y - b.y || a.x - b.x);
}
