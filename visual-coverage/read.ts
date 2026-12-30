// Reads the coverage facts from a collected visual-shots folder or the app's `visual-shots/`. The
// PR's own code wrote it all, so this only parses. A bad line or shape is compare.ts's to report,
// never a throw.

import { createHash } from 'node:crypto';
import { existsSync, globSync, readFileSync } from 'node:fs';
import path from 'node:path';
import type { Facts } from './compare.ts';

const jsonOf = (file: string): unknown => {
  try {
    return JSON.parse(readFileSync(file, 'utf8'));
  } catch {
    return undefined;
  }
};

/**
 * Where a folder keeps the sidecars: a collected folder keeps them where the checkout had them.
 *
 * @param dir the collected folder
 */
export function sideOf(dir: string): string {
  return existsSync(path.join(dir, 'visual-shots/coverage')) ? 'visual-shots/coverage' : 'coverage';
}

type Pictures = { pngs: Set<string>; hash: (rel: string) => string };

/** A shot line's shots, one a picture. A line that is no object is kept, to be reported. */
function shotsOfLine(line: string, { pngs, hash }: Pictures): unknown[] {
  if (!line.trim()) return [];
  let l: Record<string, unknown>;
  try {
    const parsed: unknown = JSON.parse(line);
    if (!parsed || typeof parsed !== 'object') throw new Error('not an object');
    l = parsed as Record<string, unknown>;
  } catch {
    return [line];
  }
  const list = Array.isArray(l.pngs) ? l.pngs : [];
  return list.map((png) => {
    const rel = typeof png === 'string' ? png : '';
    return {
      name: l.name,
      path: l.path,
      open: l.open,
      png: rel,
      generated: l.generated,
      why: l.why,
      hash: pngs.has(rel) ? hash(rel) : undefined,
    };
  });
}

function shotsIn(dir: string, side: string, pictures: Pictures): unknown[] {
  return globSync(`${side}/shots-*.jsonl`, { cwd: dir })
    .sort()
    .flatMap((file) => readFileSync(path.join(dir, file), 'utf8').split('\n'))
    .flatMap((line) => shotsOfLine(line, pictures));
}

type Offer = { via: string; on: Set<string>; at: Record<string, string> };

/** One offered item of a project's crawl, added to what is already offered under its key. */
function takeOffer(item: Record<string, unknown> | null, project: unknown, offered: Map<string, Offer>) {
  if (!item || typeof item.key !== 'string') return;
  const steps = Array.isArray(item.steps)
    ? (item.steps as ({ name?: unknown } | null)[]).map((s) => String(s?.name))
    : [];
  const via = steps.length > 0 ? `clicking ${steps.join(' then ')}` : 'a link';
  // A key only saved data reaches: on a blank device the clicks open nothing.
  const on = offered.get(item.key)?.on ?? new Set<string>();
  const at = offered.get(item.key)?.at ?? {};
  if (typeof project === 'string') on.add(project);
  if (typeof project === 'string' && typeof item.path === 'string') at[project] = item.path;
  offered.set(item.key, { via: item.saved === true ? `${via}, with saved data` : via, on, at });
}

/** Adds the keys one project's crawl looked for to what it had already. */
function addLooked(looked: Record<string, string[]>, { project, looked: keys }: Record<string, unknown>) {
  if (typeof project !== 'string' || !Array.isArray(keys)) return;
  looked[project] = [...(looked[project] ?? []), ...keys.map(String)];
}

/** What each project's crawl offered, passed over, skipped, capped and failed to shoot. */
function offersIn(dir: string, side: string) {
  const offered = new Map<string, { via: string; on: Set<string>; at: Record<string, string> }>();
  const looked: Record<string, string[]> = {};
  const attempts = new Map<string, string>();
  const skipped = new Set<string>();
  const capped = new Set<string>();
  for (const file of globSync(`${side}/offered-*.json`, { cwd: dir }).sort()) {
    const o = (jsonOf(path.join(dir, file)) ?? {}) as Record<string, unknown>;
    addLooked(looked, o);
    for (const item of Array.isArray(o.offered) ? (o.offered as (Record<string, unknown> | null)[]) : []) {
      takeOffer(item, o.project, offered);
    }
    for (const [key, error] of Object.entries((o.failed ?? {}) as Record<string, unknown>))
      attempts.set(key, String(error));
    for (const s of Array.isArray(o.skipped) ? o.skipped : []) skipped.add(String(s));
    for (const s of Array.isArray(o.capped) ? o.capped : []) capped.add(String(s));
  }
  return { offered, looked, attempts, skipped, capped };
}

/**
 * The facts of one folder.
 *
 * @param dir the collected folder: PNGs under it, and `coverage/` with the sidecars
 * @param exceptionsFile the app's `visual-coverage.json`, read as data (absent is none)
 */
export function readFacts(
  dir: string,
  exceptionsFile: string | undefined,
): Facts & { skipped: string[]; capped: string[] } {
  const side = sideOf(dir);
  const pngs = new Set(globSync('**/*.png', { cwd: dir }).filter((p) => !p.startsWith(`${side}/`)));
  // Each picture's hash is taken from the picture itself.
  const hash = (rel: string) =>
    createHash('sha256')
      .update(readFileSync(path.join(dir, rel)))
      .digest('hex');

  const shots = shotsIn(dir, side, { pngs, hash });

  const { offered, looked, attempts, skipped, capped } = offersIn(dir, side);

  return {
    offered: [...offered].map(([key, { via, on, at }]) => ({
      key,
      via,
      ...(on.size > 0 ? { on: [...on].sort() } : {}),
      ...(Object.keys(at).length > 0 ? { at } : {}),
    })),
    looked,
    sidecar: { shots },
    pngs,
    exceptions: exceptionsFile && existsSync(exceptionsFile) ? (jsonOf(exceptionsFile) ?? { bad: true }) : undefined,
    attempts,
    skipped: [...skipped],
    capped: [...capped],
  };
}
