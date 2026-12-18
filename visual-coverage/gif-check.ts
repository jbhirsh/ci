// The PR-side half of the GIF requirement (ci#317, step 2): reads a PR's
// files and description through the API, with the Actions token only, and
// runs gif-need.ts's verdict on them. It runs none of the PR's code.
//
//   node <ci clone>/visual-coverage/cli.ts gif <owner/repo> <pr> [--enforce]
//
// What it reads: the lines each changed file adds (the files' `patch`), the
// GIF scenarios the PR adds or changes (`gif.scenarios`, as PR GIFs finds
// them), the description's `pr-gif:<scenario>` markers, and its "No GIF
// needed" box (`- [ ] **You:** No GIF needed: <reason>`), which only the
// owner ticks.
//
// Not read yet, and so the verdict covers motion and nothing about new
// screens until enforcement: which keys the crawl finds on the PR's head and
// not on main (`newKeys`), and which keys each recorded scenario opened
// (`opened`). Both need main's crawl and the PR's recordings, which the
// privileged visual review reads; this check ships reporting only.

import { blanked } from '../visual-review/status.ts';
import { appConfig, appRoot } from '../lib/app.ts';
import { changedScenarios, fileScenarioName, parseApiFiles } from '../gif/workflow.ts';
import { gifVerdict } from './gif-need.ts';
import type { GifFacts, Verdict } from './gif-need.ts';

/** The lines a unified patch adds, without their `+`. */
export function addedLines(patch: string): string[] {
  return patch
    .split('\n')
    .filter((l) => l.startsWith('+') && !l.startsWith('+++'))
    .map((l) => l.slice(1));
}

/** The lines a unified patch removes, without their `-`. */
export function removedLines(patch: string): string[] {
  return patch
    .split('\n')
    .filter((l) => l.startsWith('-') && !l.startsWith('---'))
    .map((l) => l.slice(1));
}

/** The scenarios the description has a `pr-gif:<scenario>` marker for. */
export function markersOf(body: string): string[] {
  // Markers are HTML comments, so they are read from the raw text, not the blanked one.
  return [
    ...new Set([...body.matchAll(/<!--\s*pr-gif:([A-Za-z0-9._-]+)\s*-->/g)].map((m) => m[1])),
  ];
}

const WAIVER =
  /^[ \t>]*(?:[-*+]|\d+[.)])[ \t]+\[([ xX])\][ \t]+(?:[*_]*you:[*_]*[ \t]*)?[*_]*no gif needed\b[*_]*:?[ \t]*(.*)$/im;

/** The description's "No GIF needed" box: ticked or open, with its reason; a box in a comment or a code fence doesn't count. */
export function waiverOf(body: string): GifFacts['waiver'] {
  const m = WAIVER.exec(blanked(body));
  if (!m) return { state: 'absent' };
  const reason = m[2].replace(/[*_<>]/g, '').trim();
  return m[1] === ' ' ? { state: 'open', reason } : { state: 'ticked', reason };
}

/**
 * A PR's GIF verdict.
 *
 * @param repo owner/name
 * @param pr the PR's number
 * @param api `gh api` with its arguments, returning its output
 */
export function checkPr(
  repo: string,
  pr: number,
  api: (args: string[]) => string,
  root: string = appRoot(),
): Verdict {
  const raw = api([
    '--paginate',
    `repos/${repo}/pulls/${pr}/files?per_page=100`,
    '--jq',
    '.[] | {filename, status, patch}',
  ]);
  const added: Record<string, string[]> = {};
  const removed: Record<string, string[]> = {};
  for (const line of raw.split('\n')) {
    let f: { filename?: unknown; patch?: unknown };
    try {
      f = JSON.parse(line) as typeof f;
    } catch {
      continue; // not a file line
    }
    if (typeof f.filename === 'string' && typeof f.patch === 'string') {
      added[f.filename] = addedLines(f.patch);
      removed[f.filename] = removedLines(f.patch);
    }
  }
  const gif = appConfig('gif', root) as { scenarios?: string; source?: 'web' | 'ci-videos' };
  const scenarios = changedScenarios(parseApiFiles(raw), gif.scenarios, gif.source ?? 'web').map(
    fileScenarioName,
  );
  const body =
    (JSON.parse(api([`repos/${repo}/pulls/${pr}`])) as { body?: string | null }).body ?? '';
  return gifVerdict({
    newKeys: [],
    added,
    removed,
    scenarios,
    opened: {},
    markers: markersOf(body),
    waiver: waiverOf(body),
  });
}
