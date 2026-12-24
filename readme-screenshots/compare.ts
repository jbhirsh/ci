// Picks replacement README screenshots: new, resized or over CHANGED_RATIO of pixels differing
// (lib/pixels.ts). Anti-aliasing opens no PR. They go to <out dir>; publish.ts writes them.
//
//   node compare.ts <fresh dir> <out dir>
//
// Sets the `changed` output (space-separated).

import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { setOutput } from '../lib/actions.ts';
import { appConfig, appRoot } from '../lib/app.ts';
import { diff, PIXELS } from '../lib/pixels.ts';
import { CHANGED_RATIO, isShotName, settings } from './settings.ts';
import type { Pixels } from '../lib/pixels.ts';
import { isMain } from '../lib/entry.ts';

/**
 * The share of pixels that differ between two PNGs, or 1 when their sizes
 * differ (lib/pixels.ts's diff).
 */
export function diffRatio(a: Buffer, b: Buffer, pixels: Pixels) {
  return diff(a, b, pixels).ratio;
}

/**
 * Whether a fresh shot replaces the README's (undefined: there's none yet).
 */
export function shouldReplace(existing: Buffer | undefined, shot: Buffer, pixels: Pixels) {
  return existing === undefined || diffRatio(existing, shot, pixels) > CHANGED_RATIO;
}

/**
 * Copies each fresh shot that should replace the README's into `out`, and
 * returns their names, sorted.
 */
export function compare({ fresh, docs, out, pixels }: { fresh: string; docs: string; out: string; pixels: Pixels }) {
  mkdirSync(out, { recursive: true });
  const names = readdirSync(fresh)
    .filter((name) => name.endsWith('.png'))
    .sort();
  const bad = names.filter((name) => !isShotName(name));
  if (bad.length > 0) throw new Error(`not a screenshot name: ${bad.join(', ')}`);
  const replaced: string[] = [];
  for (const name of names) {
    const target = path.join(docs, name);
    const shot = readFileSync(path.join(fresh, name));
    if (!shouldReplace(existsSync(target) ? readFileSync(target) : undefined, shot, pixels)) continue;
    copyFileSync(path.join(fresh, name), path.join(out, name));
    replaced.push(name);
  }
  return replaced;
}

export async function main(argv: string[], root: string = appRoot()) {
  const [fresh, out] = argv;
  if (!fresh || !out) throw new Error('usage: compare.ts <fresh dir> <out dir>');
  const { dir } = settings(appConfig('readme-screenshots', root));
  const replaced = compare({
    fresh: path.resolve(fresh),
    docs: path.join(root, dir),
    out: path.resolve(out),
    pixels: PIXELS,
  });
  setOutput('changed', replaced.join(' '));
  return replaced;
}

if (isMain(import.meta.url)) {
  const replaced = await main(process.argv.slice(2));
  console.error(`readme-screenshots: ${replaced.length} replaced`);
  for (const name of replaced) console.error(`  ${name}`);
}
