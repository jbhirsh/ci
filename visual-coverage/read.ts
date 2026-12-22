// Reads the coverage facts out of a collected visual-shots folder (the
// artifact of the screenshot job, or the app's own `visual-shots/`): the
// shots' sidecar lines, what the crawl offered, the pictures on disk with
// their hashes. Everything in it was written by the PR's own code, so this
// only parses (a line that is not JSON, or a file of the wrong shape, is a
// problem for compare.ts to report, never a throw) and takes each picture's
// hash from the picture itself.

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

  const offered = new Map<string, { via: string; on: Set<string> }>();
  const attempts = new Map<string, string>();
  const skipped = new Set<string>();
  const capped = new Set<string>();
  for (const file of globSync(`${side}/offered-*.json`, { cwd: dir }).sort()) {
    const o = (jsonOf(path.join(dir, file)) ?? {}) as Record<string, unknown>;
    for (const item of Array.isArray(o.offered) ? (o.offered as Record<string, unknown>[]) : []) {
      if (!item || typeof item.key !== 'string') continue;
      const steps = Array.isArray(item.steps)
        ? (item.steps as ({ name?: unknown } | null)[]).map((s) => String(s?.name))
        : [];
      const via = steps.length > 0 ? `clicking ${steps.join(' then ')}` : 'a link';
      // A key only saved data reaches: on a blank device the clicks open nothing.
      const on = offered.get(item.key)?.on ?? new Set<string>();
      if (typeof o.project === 'string') on.add(o.project);
      offered.set(item.key, { via: item.saved === true ? `${via}, with saved data` : via, on });
    }
    for (const [key, error] of Object.entries((o.failed ?? {}) as Record<string, unknown>))
      attempts.set(key, String(error));
    for (const s of Array.isArray(o.skipped) ? (o.skipped as unknown[]) : []) skipped.add(String(s));
    for (const s of Array.isArray(o.capped) ? (o.capped as unknown[]) : []) capped.add(String(s));
  }

  return {
    offered: [...offered].map(([key, { via, on }]) => ({ key, via, ...(on.size > 0 ? { on: [...on].sort() } : {}) })),
    sidecar: { shots },
    pngs,
    exceptions: exceptionsFile && existsSync(exceptionsFile) ? (jsonOf(exceptionsFile) ?? { bad: true }) : undefined,
    attempts,
    skipped: [...skipped],
    capped: [...capped],
  };
}
