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

  const shots: unknown[] = [];
  for (const file of globSync(`${side}/shots-*.jsonl`, { cwd: dir }).sort()) {
    for (const line of readFileSync(path.join(dir, file), 'utf8').split('\n')) {
      if (!line.trim()) continue;
      let l: Record<string, unknown>;
      try {
        const parsed: unknown = JSON.parse(line);
        if (!parsed || typeof parsed !== 'object') throw new Error('not an object');
        l = parsed as Record<string, unknown>;
      } catch {
        shots.push(line);
        continue;
      }
      const list = Array.isArray(l.pngs) ? (l.pngs as unknown[]) : [];
      for (const png of list) {
        const rel = typeof png === 'string' ? png : '';
        shots.push({
          name: l.name,
          path: l.path,
          open: l.open,
          png: rel,
          generated: l.generated,
          why: l.why,
          hash: pngs.has(rel) ? hash(rel) : undefined,
        });
      }
    }
  }

  const offered = new Map<string, { via: string; on: Set<string>; at: Record<string, string> }>();
  const looked: Record<string, string[]> = {};
  const attempts = new Map<string, string>();
  const skipped = new Set<string>();
  const capped = new Set<string>();
  for (const file of globSync(`${side}/offered-*.json`, { cwd: dir }).sort()) {
    const o = (jsonOf(path.join(dir, file)) ?? {}) as Record<string, unknown>;
    if (typeof o.project === 'string' && Array.isArray(o.looked))
      looked[o.project] = [...(looked[o.project] ?? []), ...(o.looked as unknown[]).map(String)];
    for (const item of Array.isArray(o.offered) ? (o.offered as Record<string, unknown>[]) : []) {
      if (!item || typeof item.key !== 'string') continue;
      const steps = Array.isArray(item.steps)
        ? (item.steps as ({ name?: unknown } | null)[]).map((s) => String(s?.name))
        : [];
      const via = steps.length > 0 ? `clicking ${steps.join(' then ')}` : 'a link';
      // A key only saved data reaches: on a blank device the clicks open nothing.
      const on = offered.get(item.key)?.on ?? new Set<string>();
      const at = offered.get(item.key)?.at ?? {};
      if (typeof o.project === 'string') on.add(o.project);
      if (typeof o.project === 'string' && typeof item.path === 'string') at[o.project] = item.path;
      offered.set(item.key, { via: item.saved === true ? `${via}, with saved data` : via, on, at });
    }
    for (const [key, error] of Object.entries((o.failed ?? {}) as Record<string, unknown>))
      attempts.set(key, String(error));
    for (const s of Array.isArray(o.skipped) ? (o.skipped as unknown[]) : []) skipped.add(String(s));
    for (const s of Array.isArray(o.capped) ? (o.capped as unknown[]) : []) capped.add(String(s));
  }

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
