// What the screenshot run says about each shot, from the coverage sidecar
// (visual-coverage/record.ts, `visual-shots/coverage/shots-<worker>.jsonl`): the pop-ups open when
// it was taken, the page's path, and the page's labelled parts. The PR's own code wrote it, so
// everything is checked here and anything else is left out: the page is only less detailed.

import { globSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';

export type Part = { name: string; x: number; y: number; w: number; h: number };

export type ShotFacts = {
  path?: string;
  popups: string[];
  /** the viewport's width in CSS pixels, which the parts' boxes are in */
  width?: number;
  parts: Part[];
};

/** The most a sidecar may weigh. */
const MAX_SIDECAR = 20_000_000;
const MAX_PARTS = 80;
const MAX_NAME = 60;

function nameOf(v: unknown) {
  return typeof v === 'string' ? v.replace(/\s+/g, ' ').trim().slice(0, MAX_NAME) : '';
}

function size(v: unknown) {
  return typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : null;
}

function partsOf(v: unknown): Part[] {
  if (!Array.isArray(v)) return [];
  return v.slice(0, MAX_PARTS).flatMap((p: unknown) => {
    const o = (p ?? {}) as Record<string, unknown>;
    const name = nameOf(o.name);
    const [x, y, w, h] = [size(o.x), size(o.y), size(o.w), size(o.h)];
    return name && x !== null && y !== null && w !== null && h !== null ? [{ name, x, y, w, h }] : [];
  });
}

/** Each shot's facts by its path in the tree. */
export function shotFacts(dir: string): Map<string, ShotFacts> {
  const out = new Map<string, ShotFacts>();
  for (const file of globSync('**/coverage/shots-*.jsonl', { cwd: dir }).sort()) {
    const full = path.join(dir, file);
    if (!statSync(full).isFile() || statSync(full).size > MAX_SIDECAR) continue;
    for (const text of readFileSync(full, 'utf8').split('\n')) {
      let line: Record<string, unknown>;
      try {
        line = (JSON.parse(text) ?? {}) as Record<string, unknown>;
      } catch {
        continue;
      }
      if (!Array.isArray(line.pngs)) continue;
      const facts: ShotFacts = {
        path: typeof line.path === 'string' ? line.path.slice(0, 200) : undefined,
        popups: Array.isArray(line.open)
          ? line.open.map((o: unknown) => nameOf((o as { name?: unknown } | null)?.name)).filter(Boolean)
          : [],
        width: size(line.width) || undefined,
        parts: partsOf(line.parts),
      };
      for (const png of line.pngs) if (typeof png === 'string') out.set(png, facts);
    }
  }
  return out;
}
