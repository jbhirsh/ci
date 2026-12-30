// The screenshot run's sidecar per shot (visual-coverage/record.ts): open pop-ups, path and
// labelled parts. The PR's code wrote it, so all is checked and anything else dropped: less detail
// only.

import { globSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';

type Part = { name: string; x: number; y: number; w: number; h: number };

export type ShotFacts = {
  path?: string;
  /** what was opened to reach the shot: the dialogs and menus */
  popups: string[];
  /** those, and the route's page (`card-deck/golf`), flow steps, panels and tabs, outermost first */
  opened: string[];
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

/** The keys' own roles (visual-coverage/keys.ts) that open no pop-up. */
function isStep(role: unknown) {
  return role === 'page' || role === 'step' || role === 'tab' || role === 'region' || role === 'as';
}

function openOf(v: unknown): Pick<ShotFacts, 'popups' | 'opened'> {
  const out: Pick<ShotFacts, 'popups' | 'opened'> = { popups: [], opened: [] };
  if (!Array.isArray(v)) return out;
  for (const entry of v) {
    const o = (entry ?? {}) as Record<string, unknown>;
    const name = nameOf(o.name);
    if (!name) continue;
    out.opened.push(name);
    if (!isStep(o.role)) out.popups.push(name);
  }
  return out;
}

/** One sidecar line's facts, kept for each picture it names. A line that is no object adds nothing. */
function addLine(out: Map<string, ShotFacts>, text: string) {
  let line: Record<string, unknown>;
  try {
    line = (JSON.parse(text) ?? {}) as Record<string, unknown>;
  } catch {
    return;
  }
  if (!Array.isArray(line.pngs)) return;
  const facts: ShotFacts = {
    path: typeof line.path === 'string' ? line.path.slice(0, 200) : undefined,
    ...openOf(line.open),
    width: size(line.width) || undefined,
    parts: partsOf(line.parts),
  };
  for (const png of line.pngs) if (typeof png === 'string') out.set(png, facts);
}

/** Each shot's facts by its path in the tree. */
export function shotFacts(dir: string): Map<string, ShotFacts> {
  const out = new Map<string, ShotFacts>();
  for (const file of globSync('**/coverage/shots-*.jsonl', { cwd: dir }).sort()) {
    const full = path.join(dir, file);
    if (!statSync(full).isFile() || statSync(full).size > MAX_SIDECAR) continue;
    for (const text of readFileSync(full, 'utf8').split('\n')) addLine(out, text);
  }
  return out;
}
