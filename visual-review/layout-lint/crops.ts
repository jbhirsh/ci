// A review page's crops are measured too (ci#250): each picture is cut round its own piece, and a
// crop that runs past its picture, or cuts a neighbouring control by more than the margin the
// crop leaves round a piece, is a fault of the page's generator, found here before anyone is
// shown it. The page exposes its own boxes (`__reviewRegion`) and its measured pieces.

import { pathToFileURL } from 'node:url';
import { launch } from './capture.ts';

/** How far a crop may reach into a neighbouring control: the air it leaves round a piece. */
export const CUT_LIMIT = 5;
/** How far the piece may sit from the middle of its crop: more reads as "not centred". */
export const CENTRE_LIMIT = 12;
/** The widest a crop of one piece may be: wider pulls in a neighbour's text. */
export const WIDE_LIMIT = 330;
/** The narrowest and shortest crop the generator aims for (page-client.ts's MIN_W and MIN_H): a piece nearer the picture's edge than half of it can't be centred in one. */
const MIN_W = 150;
const MIN_H = 64;

/** Run in the page: every crop's box, and what it cuts. A string, as a test or a page's own code can't be sent as a function once instrumented. */
const CROPS = `(() => {
  const data = JSON.parse(document.getElementById('data').textContent);
  const out = [];
  data.states.forEach((st, i) => st.units.forEach((u, ui) => u.items.forEach((it, k) => {
    const both = !!(it.mock && it.build);
    const here = it.mock && !it.build ? 'mock' : it.build && !it.mock ? 'build' : '';
    const uses = here ? [here] : both ? ['mock', 'build'] : [''];
    uses.forEach((side) => {
      const r = window.__reviewRegion(i, ui, k, side || undefined);
      const sides = side ? [side] : ['mock', 'build'];
      const sz = st.size;
      const W = Math.max(...sides.filter((s) => sz[s]).map((s) => sz[s][0]));
      const H = Math.max(...sides.filter((s) => sz[s]).map((s) => sz[s][1]));
      const bs = sides.map((s) => it[s]).filter(Boolean);
      let px0 = Math.min(...bs.map((b) => b.x)), px1 = Math.max(...bs.map((b) => b.x + b.w));
      let py0 = Math.min(...bs.map((b) => b.y)), py1 = Math.max(...bs.map((b) => b.y + b.h));
      const pieceW = px1 - px0;
      const dirs = it.parts.map((p) => p.dir);
      // a corner's radius is read at the corner (the generator cuts the crop to 48px of it), so the piece is centred there
      if (dirs.length && dirs.every((d) => /^(squarer|rounder)$/.test(d))) { px1 = Math.min(px1, px0 + 48); py1 = Math.min(py1, py0 + 48); }
      // a piece shown with the one above it (higher, lower) may sit off the middle by half the context the crop adds above it (its middle is between the piece's and the piece-with-context's)
      let ctxH = 0;
      if (it.above && dirs.some((d) => /^(higher|lower)$/.test(d))) sides.forEach((s) => { const a = it.above[s]; if (a) ctxH = Math.max(ctxH, py0 - (a.y + a.h - 6)); });
      // a piece so near the picture's own edge that a centred crop would be narrower than the crop's floor can't be centred: the crop ends where the picture does
      const atX = (r.x <= 0.5 || r.x + r.w >= W - 0.5) && 2 * Math.min((px0 + px1) / 2, W - (px0 + px1) / 2) < ${MIN_W};
      const atY = (r.y <= 0.5 || r.y + r.h >= H - 0.5) && 2 * Math.min((py0 + py1) / 2, H - (py0 + py1) / 2) < ${MIN_H};
      // a neighbour that touches the piece on the short side holds the crop off the middle: centring would cut it
      const allPieces = sides.flatMap((s) => (st.pieces && st.pieces[s]) || []).filter((q) => !(q.x <= px0 && q.y <= py0 && q.x + q.w >= px1 && q.y + q.h >= py1));
      // the crop reaches further on one side because a neighbour there is taken in whole rather than cut: centring would cut it; its edge is the neighbour's outer edge, within 6px
      const holdsX = (long) => allPieces.some((q) => {
        const oy = Math.min(r.y + r.h, q.y + q.h) - Math.max(r.y, q.y);
        return oy > 1 && (long === 'left' ? q.x >= r.x - 1 && q.x <= r.x + 6 && q.x + q.w <= px0 + 1 : q.x + q.w > px1 + 1 && q.x >= r.x - 1 && q.x + q.w <= r.x + r.w + 1 && q.x + q.w >= r.x + r.w - 6);
      });
      const holdsY = (long) => allPieces.some((q) => {
        const ox = Math.min(r.x + r.w, q.x + q.w) - Math.max(r.x, q.x);
        return ox > 1 && (long === 'top' ? q.y >= r.y - 1 && q.y <= r.y + 6 && q.y + q.h <= py0 + 1 : q.y >= py1 - 1 && q.y + q.h <= r.y + r.h + 1 && q.y + q.h >= r.y + r.h - 6);
      });
      // the control the piece sits in (a row, a pill): a crop of the whole control is as wide and as centred as it can be
      const hosts = sides.flatMap((s) => (st.pieces && st.pieces[s]) || []).filter((q) => q.x <= px0 + 1 && q.y <= py0 + 1 && q.x + q.w >= px1 - 1 && q.y + q.h >= py1 - 1 && (q.w > px1 - px0 + 2 || q.h > py1 - py0 + 2));
      const host = hosts.sort((a, b) => a.w * a.h - b.w * b.h)[0];
      const wholeHost = !!host && r.w >= host.w - 8 && r.x >= host.x - 1 && r.x + r.w <= host.x + host.w + 1;
      const longX = px0 - r.x > r.x + r.w - px1 ? 'left' : 'right', longY = py0 - r.y > r.y + r.h - py1 ? 'top' : 'bottom';
      const offX = atX || wholeHost || holdsX(longX) ? 0 : Math.abs((r.x + r.w / 2) - (px0 + px1) / 2), offY = atY || holdsY(longY) ? 0 : Math.max(0, Math.abs((r.y + r.h / 2) - (py0 + py1) / 2) - ctxH / 2);
      let cut = 0, who = '';
      sides.forEach((s) => ((st.pieces && st.pieces[s]) || []).forEach((q0) => {
        // a piece the picture itself ends inside is held to the picture's edge
        const z = sz[s] || [W, H], qy1 = Math.min(q0.y + q0.h, z[1]), qx1 = Math.min(q0.x + q0.w, z[0]);
        const q = { x: q0.x, y: q0.y, w: qx1 - q0.x, h: qy1 - q0.y };
        const ox = Math.min(r.x + r.w, q.x + q.w) - Math.max(r.x, q.x), oy = Math.min(r.y + r.h, q.y + q.h) - Math.max(r.y, q.y);
        if (ox <= 1 || oy <= 1) return;
        const inside = q.x >= r.x - 1 && q.y >= r.y - 1 && q.x + q.w <= r.x + r.w + 1 && q.y + q.h <= r.y + r.h + 1;
        const holds = q.x <= r.x + 1 && q.y <= r.y + 1 && q.x + q.w >= r.x + r.w - 1 && q.y + q.h >= r.y + r.h - 1;
        // a neighbour that overlaps the piece itself (and does not hold it) is part of the piece's own place: no crop of the piece parts them
        const pox = Math.min(px1, q.x + q.w) - Math.max(px0, q.x), poy = Math.min(py1, q.y + q.h) - Math.max(py0, q.y);
        const meets = pox > 1 && poy > 1 && !(q.x <= px0 + 1 && q.y <= py0 + 1 && q.x + q.w >= px1 - 1 && q.y + q.h >= py1 - 1);
        if (inside || holds || meets || q.w > Math.max(6 * r.w, 960) || q.h > Math.max(6 * r.h, 400)) return;
        const d = Math.min(ox, oy);
        if (d > cut) { cut = d; who = s; }
      }));
      out.push({ state: st.name, name: it.name || '', side: side || 'both', out: r.x < -0.5 || r.y < -0.5 || r.x + r.w > W + 1 || r.y + r.h > H + 1, cut: Math.round(cut), who, off: Math.round(Math.max(offX, offY)), wide: wholeHost ? 0 : Math.round(r.w), piece: Math.round(pieceW) });
    });
  })));
  const features = [];
  data.states.forEach((st) => ['mock', 'build'].forEach((s) => ((st.features && st.features[s]) || []).forEach((f) => {
    const z = st.size[s];
    if (z && (f.box.x < -0.5 || f.box.y < -0.5 || f.box.x + f.box.w > z[0] + 1 || f.box.y + f.box.h > z[1] + 1)) features.push({ state: st.name, side: s });
  })));
  // a feature the state names must be found in both pictures: one found on one side only means the mock and the build are not the same piece
  const missing = [];
  data.states.forEach((st) => {
    const m = ((st.features && st.features.mock) || []).length, b = ((st.features && st.features.build) || []).length;
    if (st.size.mock && st.size.build && (m > 0) !== (b > 0)) missing.push({ state: st.name, side: m > 0 ? 'build' : 'mock' });
  });
  return { crops: out, features, missing };
})()`;

export type CropReport = {
  crops: {
    state: string;
    name: string;
    side: string;
    out: boolean;
    cut: number;
    who: string;
    off?: number;
    wide?: number;
    piece?: number;
  }[];
  features: { state: string; side: string }[];
  missing?: { state: string; side: string }[];
};

/** The faults of a page's crops, one line each; none when every crop is whole and clean. */
export function cropFaults(report: CropReport, limit = CUT_LIMIT): string[] {
  return [
    ...report.crops
      .filter((c) => c.off === undefined || c.wide === undefined || c.piece === undefined)
      .map(
        (c) =>
          `${c.state}: the crop of "${c.name}" (${c.side}) was not measured for centring and width: the report is from an older format`,
      ),
    ...report.crops
      .filter((c) => c.out)
      .map((c) => `${c.state}: the crop of "${c.name}" (${c.side}) runs past its picture`),
    ...report.crops
      .filter((c) => (c.off ?? 0) > CENTRE_LIMIT)
      .map(
        (c) =>
          `${c.state}: the crop of "${c.name}" (${c.side}) has its piece ${c.off}px off the middle`,
      ),
    ...report.crops
      .filter((c) => (c.wide ?? 0) > Math.max(WIDE_LIMIT, (c.piece ?? 0) + 80))
      .map(
        (c) =>
          `${c.state}: the crop of "${c.name}" (${c.side}) is ${c.wide}px wide: it takes in a neighbour's text`,
      ),
    ...report.crops
      .filter((c) => c.cut > limit)
      .map(
        (c) =>
          `${c.state}: the crop of "${c.name}" (${c.side}) cuts a neighbouring control by ${c.cut}px on the ${c.who}`,
      ),
    ...(report.missing ?? []).map(
      (f) =>
        `${f.state}: the feature is not found in the ${f.side}: its selector matches nothing there`,
    ),
    ...report.features.map((f) => `${f.state}: an outline on the ${f.side} runs past its picture`),
  ];
}

/** Opens the page at a desktop width and reads every crop's box. */
export async function measureCrops(file: string, width = 1470): Promise<CropReport> {
  const browser = await launch();
  try {
    const page = await browser.newPage({
      viewport: { width, height: 900 },
      deviceScaleFactor: 1,
      colorScheme: 'dark',
    });
    await page.goto(pathToFileURL(file).href);
    return (await page.evaluate(CROPS)) as CropReport;
  } finally {
    await browser.close();
  }
}

/** The page file's crop faults. */
export async function checkCrops(file: string): Promise<string[]> {
  return cropFaults(await measureCrops(file));
}
