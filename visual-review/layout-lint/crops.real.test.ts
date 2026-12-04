// The crop gate's own measuring code (CROPS in crops.ts) run in a browser on a small page whose
// `__reviewRegion` answers a fixed box for each item: each case has a good crop the gate passes and
// a bad one it names, so a broken exemption (picture edge, held neighbour, whole control, context
// above, corner) or a broken measure fails here. Skipped where there is no browser.
import { existsSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { webkit } from 'playwright';
import { describe, expect, it } from 'vitest';
import { cropFaults, measureCrops } from './crops.ts';

const hasBrowser = (() => {
  try {
    return existsSync(webkit.executablePath());
  } catch {
    return false;
  }
})();

type Box = { x: number; y: number; w: number; h: number };
type Case = {
  name: string;
  piece: Box;
  crop: Box;
  pieces?: Box[];
  parts?: string[];
  above?: Box;
};

/** One state for each case (its own neighbours), each holding one item whose crop box is given. */
const measure = async (cases: Case[]) => {
  const states = cases.map((c) => ({
    name: c.name,
    size: { mock: [402, 300] },
    pieces: { mock: c.pieces ?? [], build: [] },
    features: { mock: [], build: [] },
    units: [
      {
        items: [
          {
            name: c.name,
            mock: c.piece,
            parts: (c.parts ?? ['wider']).map((dir) => ({ dir })),
            above: c.above ? { mock: c.above } : undefined,
          },
        ],
      },
    ],
  }));
  const regions = Object.fromEntries(cases.map((c) => [c.name, c.crop]));
  const html = `<!doctype html><meta charset="utf-8"><script id="data" type="application/json">${JSON.stringify({ states })}</script><script>
    var R = ${JSON.stringify(regions)}, N = ${JSON.stringify(cases.map((c) => c.name))};
    window.__reviewRegion = function (i) { return R[N[i]]; };
  </script>`;
  const file = path.join(mkdtempSync(path.join(tmpdir(), 'cropgate-')), 'index.html');
  writeFileSync(file, html);
  const report = await measureCrops(file);
  const by = (n: string) => report.crops.find((c) => c.name === n)!;
  return { report, by };
};

const P = { x: 200, y: 100, w: 60, h: 30 };

describe.skipIf(!hasBrowser)('the crop gate, in a real browser', () => {
  it('measures how far the piece is off the middle, how wide the crop is and how far it cuts a neighbour', async () => {
    const { by } = await measure([
      { name: 'centred', piece: P, crop: { x: 130, y: 80, w: 200, h: 70 } },
      { name: 'off', piece: P, crop: { x: 100, y: 80, w: 300, h: 70 } },
      {
        name: 'cut',
        piece: P,
        crop: { x: 130, y: 80, w: 200, h: 70 },
        pieces: [{ x: 300, y: 90, w: 100, h: 40 }],
      },
    ]);
    expect(by('centred')).toMatchObject({ off: 0, wide: 200, piece: 60, cut: 0, out: false });
    expect(by('off').off).toBe(20);
    expect(by('cut')).toMatchObject({ cut: 30, who: 'mock' });
  });

  it('does not hold a crop to a neighbour that overlaps the piece itself, but does to one beside it', async () => {
    const crop = { x: 130, y: 80, w: 200, h: 70 };
    const { by } = await measure([
      { name: 'over', piece: P, crop, pieces: [{ x: 250, y: 90, w: 100, h: 30 }] },
      { name: 'beside', piece: P, crop, pieces: [{ x: 262, y: 90, w: 100, h: 30 }] },
    ]);
    expect(by('over').cut).toBe(0);
    expect(by('beside').cut).toBe(30);
  });

  it('flags a crop that runs past its picture', async () => {
    const { by } = await measure([
      { name: 'past', piece: P, crop: { x: 130, y: 80, w: 300, h: 70 } },
    ]);
    expect(by('past').out).toBe(true);
  });

  it('excuses centring at the picture edge only where a centred crop would be narrower than the floor', async () => {
    const { by } = await measure([
      {
        name: 'edge-good',
        piece: { x: 0, y: 100, w: 40, h: 30 },
        crop: { x: 0, y: 80, w: 150, h: 70 },
      },
      {
        name: 'edge-bad',
        piece: { x: 100, y: 100, w: 40, h: 30 },
        crop: { x: 0, y: 80, w: 402, h: 70 },
      },
    ]);
    expect(by('edge-good').off).toBe(0);
    expect(by('edge-bad').off).toBe(81);
  });

  it("excuses centring where a neighbour is taken in whole, only up to that neighbour's outer edge", async () => {
    const text = { x: 150, y: 100, w: 10, h: 30 };
    const { by } = await measure([
      { name: 'held-good', piece: P, crop: { x: 150, y: 80, w: 120, h: 70 }, pieces: [text] },
      { name: 'held-bad', piece: P, crop: { x: 30, y: 80, w: 260, h: 70 }, pieces: [text] },
    ]);
    expect(by('held-good').off).toBe(0);
    expect(by('held-bad').off).toBe(70);
  });

  it('excuses a crop of the whole control the piece sits in, and not a partial one', async () => {
    const row = { x: 20, y: 90, w: 360, h: 50 };
    const { by } = await measure([
      { name: 'row-good', piece: P, crop: { x: 20, y: 80, w: 360, h: 70 }, pieces: [row] },
      { name: 'row-bad', piece: P, crop: { x: 20, y: 80, w: 250, h: 70 }, pieces: [row] },
    ]);
    expect(by('row-good')).toMatchObject({ off: 0, wide: 0 });
    expect(by('row-bad').off).toBeGreaterThan(12);
  });

  it('lets a piece shown with the one above it sit off the middle by half the context, no more', async () => {
    const above = { x: 100, y: 40, w: 200, h: 40 };
    const { by } = await measure([
      {
        name: 'ctx-good',
        piece: P,
        crop: { x: 130, y: 60, w: 200, h: 90 },
        above,
        parts: ['higher'],
      },
      {
        name: 'ctx-bad',
        piece: P,
        crop: { x: 130, y: 20, w: 200, h: 90 },
        above,
        parts: ['higher'],
      },
      { name: 'ctx-none', piece: P, crop: { x: 130, y: 60, w: 200, h: 90 }, parts: ['wider'] },
    ]);
    expect(by('ctx-good').off).toBe(0);
    expect(by('ctx-bad').off).toBeGreaterThan(12);
    expect(by('ctx-none').off).toBe(10);
  });

  it('measures a corner-only difference against the corner, not the whole piece', async () => {
    const card = { x: 50, y: 100, w: 300, h: 100 };
    const { by } = await measure([
      {
        name: 'corner',
        piece: card,
        crop: { x: 41, y: 91, w: 66, h: 66 },
        parts: ['rounder'],
      },
      {
        name: 'not-corner',
        piece: card,
        crop: { x: 41, y: 91, w: 66, h: 66 },
        parts: ['wider'],
      },
    ]);
    expect(by('corner').off).toBe(0);
    expect(by('not-corner').off).toBeGreaterThan(12);
  });

  it('turns what it measures into the faults a page is held to', async () => {
    const { report } = await measure([
      { name: 'ok', piece: P, crop: { x: 130, y: 80, w: 200, h: 70 } },
      { name: 'bad', piece: P, crop: { x: 100, y: 80, w: 300, h: 70 } },
    ]);
    expect(cropFaults(report)).toEqual([
      'bad: the crop of "bad" (mock) has its piece 20px off the middle',
    ]);
  });
});
