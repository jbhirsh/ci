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
// The new keys (`newKeys`) come from the caller: the privileged visual review
// compares the PR's crawl with main's (delta.ts), which this check can't read.
// Which keys a scenario opens (`opened`) is read from the scenario's source at
// the PR's head (openedBy): a recording would be exact, but the review runs
// before the GIFs exist, so a scenario counts when its source names the dialog
// or the route.

import { blanked } from '../visual-review/status.ts';
import { appConfig, appRoot } from '../lib/app.ts';
import { changedScenarios, fileScenarioName } from '../gif/workflow.ts';
import { commentOnly } from '../comment-only/code.ts';
import { typescriptFor } from '../comment-only/git.ts';
import { gifVerdict } from './gif-need.ts';
import type { GifFacts, Verdict } from './gif-need.ts';

/** The lines a unified patch adds, without their `+`. A file's `patch` has hunks only, never `+++` headers. */
export function addedLines(patch: string): string[] {
  return patch
    .split('\n')
    .filter((l) => l.startsWith('+'))
    .map((l) => l.slice(1));
}

/** The lines a unified patch removes, without their `-`. */
export function removedLines(patch: string): string[] {
  return patch
    .split('\n')
    .filter((l) => l.startsWith('-'))
    .map((l) => l.slice(1));
}

/** The scenarios the description has a `pr-gif:<scenario>` marker for. */
export function markersOf(body: string): string[] {
  // Markers are HTML comments, so they are read from the raw text, not the blanked one.
  return [...new Set([...body.matchAll(/<!--\s*pr-gif:([A-Za-z0-9._-]+)\s*-->/g)].map((m) => m[1]))];
}

/** The box's line: its `[x]` is group 1, its reason group 2. */
function waiverPattern(): RegExp {
  return /^[ \t>]*(?:[-*+]|\d+[.)])[ \t]+\[([ xX])\][ \t]+(?:[*_]*you:[*_]*[ \t]*)?[*_]*no gif needed\b[*_]*:?[ \t]*(.*)$/im;
}

/** The description's "No GIF needed" box: ticked or open, with its reason; a box in a comment or a code fence doesn't count. */
export function waiverOf(body: string): GifFacts['waiver'] {
  const m = waiverPattern().exec(blanked(body));
  if (!m) return { state: 'absent' };
  const reason = m[2].replace(/[*_<>]/g, '').trim();
  return m[1] === ' ' ? { state: 'open', reason } : { state: 'ticked', reason };
}

/** The static start of a route pattern: `/rules/:slug` is `/rules/`. */
function routeStart(route: string): string {
  return route.split(':')[0];
}

/**
 * The new keys each scenario's source opens. A key with a pop-up is opened when the
 * source names the innermost pop-up's accessible name in quotes and the route's own
 * start; a bare route when the source names the route's start in quotes. It is a
 * reading of the source, not a recording: it can say yes to a scenario that only
 * mentions the name, and the owner's eye on the GIF is the rest of the check.
 *
 * @param sources each scenario's name and its source
 * @param newKeys the keys the head adds
 */
export function openedBy(sources: Record<string, string>, newKeys: string[]): Record<string, string[]> {
  const quoted = (source: string, text: string) =>
    ["'", '"', '`'].some((q) => source.includes(`${q}${text}`) || source.includes(`${text}${q}`));
  const result: Record<string, string[]> = {};
  for (const [name, source] of Object.entries(sources)) {
    result[name] = newKeys.filter((key) => {
      const [route, ...pops] = key.split(' › ');
      const start = routeStart(route);
      const popup = pops[pops.length - 1];
      const named = pops.length === 0 || quoted(source, popup.slice(popup.indexOf(':') + 1));
      return named && quoted(source, start || '/');
    });
  }
  return result;
}

/** What a PR's verdict is read from. */
export interface PrFacts {
  /** the PR's files, as the API lists them (a file with no patch, a binary, has none) */
  files: { filename: string; status: string; patch?: string }[];
  /** the description */
  body: string;
  /** the keys the head's crawl finds and the base's does not */
  newKeys: string[];
  /** a file of the PR at its head */
  source: (file: string) => string;
  /** whether a changed file's change is comments alone, which PR GIFs doesn't record */
  sameCode?: (file: string) => boolean;
}

/**
 * A PR's GIF verdict from its facts.
 *
 * @param facts what the API says of the PR
 * @param root the app's checkout, for its `gif` setting
 */
export function verdictOf(facts: PrFacts, root: string = appRoot()): Verdict {
  const added: Record<string, string[]> = {};
  const removed: Record<string, string[]> = {};
  for (const f of facts.files) {
    if (typeof f.patch === 'string') {
      added[f.filename] = addedLines(f.patch);
      removed[f.filename] = removedLines(f.patch);
    }
  }
  const gif = appConfig('gif', root) as { scenarios?: string; source?: 'web' | 'ci-videos' };
  const counts = (file: string) =>
    changedScenarios([{ file, removed: false }], gif.scenarios, gif.source ?? 'web').length > 0;
  const changed = changedScenarios(
    facts.files
      .filter((f) => !(f.status === 'modified' && counts(f.filename) && facts.sameCode?.(f.filename)))
      .map((f) => ({ file: f.filename, removed: f.status === 'removed' })),
    gif.scenarios,
    gif.source ?? 'web',
  );
  const sources: Record<string, string> = {};
  if (facts.newKeys.length > 0) {
    for (const file of changed) sources[fileScenarioName(file)] = facts.source(file);
  }
  return gifVerdict({
    newKeys: facts.newKeys,
    added,
    removed,
    scenarios: changed.map(fileScenarioName),
    opened: openedBy(sources, facts.newKeys),
    markers: markersOf(facts.body),
    waiver: waiverOf(facts.body),
  });
}

/**
 * A PR's GIF verdict, read with `gh api`.
 *
 * @param repo owner/name
 * @param pr the PR's number
 * @param api `gh api` with its arguments, returning its output
 * @param root the app's checkout, for its `gif` setting
 * @param newKeys the keys the head's crawl finds and the base's does not
 */
export function checkPr(
  repo: string,
  pr: number,
  api: (args: string[]) => string,
  root: string = appRoot(),
  newKeys: string[] = [],
): Verdict {
  const raw = api([
    '--paginate',
    `repos/${repo}/pulls/${pr}/files?per_page=100`,
    '--jq',
    '.[] | {filename, status, patch}',
  ]);
  const files: PrFacts['files'] = [];
  for (const line of raw.split('\n')) {
    let f: { filename?: unknown; status?: unknown; patch?: unknown } | null;
    try {
      f = JSON.parse(line) as typeof f;
    } catch {
      continue; // not a file line
    }
    if (f !== null && typeof f.filename === 'string') {
      files.push({ filename: f.filename, status: f.status as string, patch: f.patch as string });
    }
  }
  const pull = JSON.parse(api([`repos/${repo}/pulls/${pr}`])) as {
    body?: string | null;
    head: { sha: string };
    base: { sha: string };
  };
  const at = (file: string, sha: string) =>
    api(['-H', 'Accept: application/vnd.github.raw', `repos/${repo}/contents/${file}?ref=${sha}`]);
  const ts = typescriptFor(root);
  return verdictOf(
    {
      files,
      body: pull.body ?? '',
      newKeys,
      source: (file) => at(file, pull.head.sha),
      sameCode: (file) => commentOnly(ts, file, at(file, pull.base.sha), at(file, pull.head.sha)),
    },
    root,
  );
}
