// The sync's (ci#109) planned app changes: files, line counts, commits, PR, action, blockers. Pure,
// shared by sync.ts, the dry run and self-test.
//
// A file differs by bytes (Buffer.equals), never parsed. Line counts are for the PR table; CRLF
// files count as wholly changed.

import { createHash } from 'node:crypto';
import { newest } from '../lib/github.ts';
import type { Companion, Resolved } from './manifest.ts';
import { must } from '../lib/must.ts';

/** The one branch every sync PR comes from, in every app. */
export const BRANCH = 'bot/sync-files';
/** This repository, which holds every synced file's source. */
export const CI_REPO = 'jbhirsh/ci';
/** The longest commit subject the apps' commit check allows. */
const MAX_SUBJECT = 72;
/**
 * The most cells the line diff fills (lines before × lines after, once the
 * common start and end are set aside). Past it the counts say every line in
 * between changed: an overcount, never a throw or a long wait.
 */
const MAX_CELLS = 4_000_000;

/** One file the sync writes in an app. */
export type Change = {
  /** where the app holds it */
  path: string;
  /** where this repo holds its content */
  source: string;
  /** the app's variant's reason, when it has one */
  why: string | undefined;
  status: 'added' | 'updated' | 'removed';
  /** what the app's file becomes; empty for a removed one */
  bytes: Buffer;
  /** lines */
  stat: { added: number; removed: number };
  /** keys this file adds to the app's ci.json */
  companions: Companion[];
};

/**
 * Whether two files hold the same bytes.
 */
export const sameBytes = (a: Uint8Array, b: Uint8Array) => Buffer.from(a).equals(Buffer.from(b));

/** Whether both texts name their workflow (`name:`), differently. */
function renamed(before: string, after: string): boolean {
  const [was, now] = [before, after].map((text) => /^name: (.+)$/m.exec(text)?.[1]);
  return was !== undefined && now !== undefined && was !== now;
}

/** The longest common run of x[i..] and y[j..], for every i and j. */
function commonRuns(x: string[], y: string[]) {
  // One flat table, read with a default: a checked lookup per cell is too slow for millions.
  const width = y.length + 1;
  const lengths = new Uint32Array((x.length + 1) * width);
  const run = (i: number, j: number) => lengths[i * width + j] ?? 0;
  for (let i = x.length - 1; i >= 0; i--) {
    for (let j = y.length - 1; j >= 0; j--) {
      lengths[i * width + j] = x[i] === y[j] ? run(i + 1, j + 1) + 1 : Math.max(run(i + 1, j), run(i, j + 1));
    }
  }
  return run;
}

/** The lines x loses and y gains along the common runs. */
function walk(x: string[], y: string[], run: (i: number, j: number) => number) {
  const removed: string[] = [];
  const added: string[] = [];
  let i = 0;
  let j = 0;
  while (i < x.length && j < y.length) {
    if (x[i] === y[j]) {
      i++;
      j++;
    } else if (run(i + 1, j) >= run(i, j + 1)) {
      removed.push(must(x[i++]));
    } else {
      added.push(must(y[j++]));
    }
  }
  removed.push(...x.slice(i));
  added.push(...y.slice(j));
  return { removed, added };
}

/**
 * Lines lost and gained between texts, by longest common subsequence over `\n` lines. Never throws.
 */
export function lineDiff(before: string, after: string): { removed: string[]; added: string[] } {
  const a = before.split('\n');
  const b = after.split('\n');
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start++;
  let endA = a.length;
  let endB = b.length;
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) {
    endA--;
    endB--;
  }
  const x = a.slice(start, endA);
  const y = b.slice(start, endB);
  if (x.length * y.length > MAX_CELLS) return { removed: x, added: y };
  return walk(x, y, commonRuns(x, y));
}

/**
 * How many lines a change adds and removes.
 */
export function diffStat(before: string, after: string) {
  const { removed, added } = lineDiff(before, after);
  return { added: added.length, removed: removed.length };
}

/**
 * The id git (and GitHub's API) gives a file's content: a blob's SHA-1.
 */
export function blobSha(bytes: Uint8Array) {
  return createHash('sha1').update(`blob ${bytes.length}\0`).update(bytes).digest('hex');
}

/**
 * Whether a companion's key is already in the app's settings (it is then
 * never written: an app's own value stays).
 */
export function holds(settings: Record<string, unknown>, key: string[]): boolean {
  const [segment, ...rest] = key;
  if (segment === undefined) return true;
  if (!Object.hasOwn(settings, segment)) return false;
  const next = settings[segment];
  if (rest.length === 0) return true;
  return typeof next === 'object' && next !== null && holds(next as Record<string, unknown>, rest);
}

/**
 * Differing files, in manifest order. Companions only for added files whose key is missing.
 *
 * @param files the app's synced files (manifest.ts's resolve)
 * @param readSource a file of this repo
 * @param readApp a file of the app, or null when absent
 * @param settings app's `.github/ci.json`
 */
export function changesFor(
  files: Resolved[],
  readSource: (source: string) => Buffer,
  readApp: (file: string) => Buffer | null,
  settings: Record<string, unknown>,
  retired: readonly { path: string; why: string }[] = [],
): Change[] {
  const removed: Change[] = retired.flatMap(({ path, why }) => {
    const current = readApp(path);
    if (current === null) return [];
    return [
      {
        path,
        source: 'sync/manifest.json',
        why,
        status: 'removed',
        bytes: Buffer.alloc(0),
        stat: diffStat(current.toString('utf8'), ''),
        companions: [],
      },
    ];
  });
  const written: Change[] = files.flatMap((file) => {
    const bytes = readSource(file.source);
    const current = readApp(file.path);
    if (current !== null && sameBytes(current, bytes)) return [];
    const before = current === null ? '' : current.toString('utf8');
    const after = bytes.toString('utf8');
    return [
      {
        path: file.path,
        source: file.source,
        why: file.why,
        status: current === null ? 'added' : 'updated',
        bytes,
        stat: diffStat(before, after),
        // Also on a renaming update: ci.json then needs the workflow's new name.
        companions:
          current === null || renamed(before, after) ? file.companions.filter(({ key }) => !holds(settings, key)) : [],
      },
    ];
  });
  return [...written, ...removed];
}

/**
 * A link to a file of this repo at a commit.
 */
const blob = (sha: string, file: string) => `https://github.com/${CI_REPO}/blob/${sha}/${file}`;

/**
 * A change's commit: one per file, its subject naming it (base name if too long).
 */
export function commitMessage(change: Change, ciSha: string): { subject: string; body: string } {
  const full = `Sync ${change.path} with ${CI_REPO}`;
  const subject = full.length <= MAX_SUBJECT ? full : `Sync ${change.path.split('/').at(-1)} with ${CI_REPO}`;
  const lines = [
    change.status === 'removed'
      ? `${CI_REPO} retired this file (sync/manifest.json at ${ciSha.slice(0, 7)}), so this deletes it.`
      : `${CI_REPO} holds the copy every app keeps in step (sync/manifest.json); this ` +
        `${change.status === 'added' ? 'adds it' : "brings this repo's copy to it"}, from ` +
        `${change.source} at ${ciSha.slice(0, 7)}.`,
  ];
  if (change.why) {
    lines.push('', change.status === 'removed' ? `Why: ${change.why}` : `This repo's copy is a variant: ${change.why}`);
  }
  if (change.companions.length > 0) {
    lines.push(
      '',
      `.github/ci.json gains what the file needs there: ${change.companions.map(({ key }) => key.join('.')).join(', ')}.`,
    );
  }
  return { subject: subject.slice(0, MAX_SUBJECT), body: lines.join('\n') };
}

/**
 * Every sync PR's opening mark: only such a PR is rebuilt, as anyone can push bot/sync-files.
 */
export const MARKER = '<!-- sync-files -->';

/** Every sync PR's title. */
export const PR_TITLE = `Sync shared files with ${CI_REPO}`;

/** The characters a table cell's code may not hold as themselves, as entities. */
const ENTITIES = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '|': '&#124;', '\\': '&#92;' };

/**
 * A path as code in a table cell. A code span can't hold `|` safely, so it is an HTML <code> with
 * special characters as entities.
 */
export const codeCell = (text: string) =>
  `<code>${text.replace(/\s+/g, ' ').replace(/[&<>|\\]/g, (char) => ENTITIES[char as keyof typeof ENTITIES])}</code>`;

/**
 * The sync PR's description: changes, sources and variant reasons, in the template's headings.
 */
export function prBody({ ciSha, runUrl, changes }: { ciSha: string; runUrl?: string; changes: Change[] }) {
  const variants = changes.filter((change) => change.why && change.status !== 'removed');
  const removed = changes.filter((change) => change.status === 'removed');
  const companions = changes.flatMap((change) =>
    change.companions.map((companion) => ({ file: change.path, key: companion.key })),
  );
  return [
    MARKER,
    '## Goal',
    '',
    `- Brings this repo's copies of the files [${CI_REPO}](https://github.com/${CI_REPO}) keeps in ` +
      `step ([\`sync/manifest.json\`](${blob(ciSha, 'sync/manifest.json')})) to ` +
      `[${ciSha.slice(0, 7)}](https://github.com/${CI_REPO}/commit/${ciSha}).`,
    `- Opened by ${CI_REPO}'s sync${runUrl ? ` ([run](${runUrl}))` : ''}; it merges itself once the ` +
      'required checks pass.',
    `- Change a synced file in ${CI_REPO}, never here: the next sync reverts a hand edit.`,
    '',
    '## Changes',
    '',
    '| File | Change | Source | Lines |',
    '|---|---|---|---|',
    ...changes.map(
      (change) =>
        `| ${codeCell(change.path)} | ${change.status} ` +
        `| [${codeCell(change.source)}](${blob(ciSha, change.source)}) ` +
        `| +${change.stat.added} −${change.stat.removed} |`,
    ),
    ...(variants.length > 0
      ? ['', ...variants.map((change) => `- \`${change.path}\` is this app's variant: ${change.why}`)]
      : []),
    ...(removed.length > 0 ? ['', ...removed.map((change) => `- \`${change.path}\` is deleted: ${change.why}`)] : []),
    ...(companions.length > 0
      ? [
          '',
          ...companions.map(
            ({ file, key }) =>
              `- \`.github/ci.json\` gains \`${key.join('.')}\`, which \`${file}\` needs (an existing key is never overwritten).`,
          ),
        ]
      : []),
    '',
    '## Checklist',
    '',
    `- [x] Only files ${CI_REPO} keeps in step, one commit each, byte-identical to their source.`,
    '- Nothing to do: a review thread or a failing check on this PR turns the next sync run red, naming it.',
  ].join('\n');
}

/**
 * The dry run's report: the PR the sync would open, or that there is none.
 */
export function report(app: string, changes: Change[], ciSha: string): string[] {
  if (changes.length === 0) return [`${app}: every synced file matches ${CI_REPO}; no PR.`];
  return [
    `${app}: would open or update one PR from ${BRANCH}, "${PR_TITLE}", with ${changes.length} commit(s):`,
    ...changes.map((change) => {
      const { subject } = commitMessage(change, ciSha);
      const notes = [
        change.status,
        `+${change.stat.added} −${change.stat.removed}`,
        ...(change.why && change.status !== 'removed' ? ['variant'] : []),
        ...change.companions.map(({ key }) => `ci.json gains ${key.join('.')}`),
      ];
      return `  - ${subject} (${notes.join(', ')})`;
    }),
  ];
}

/**
 * The sync PR's action: `none`, `close` (no diff), `build`, or `keep`. Keep: same bytes, mergeable
 * (rebuilds rerun checks, an hour in sift). `behind`/`dirty` rebuild.
 *
 * @param state `matches`: the branch changes exactly the differing files and
 *   bytes; `mergeable`: GitHub's `mergeable_state`
 */
export function decide({
  changes,
  open,
  matches,
  mergeable,
}: {
  changes: number;
  open: boolean;
  matches: boolean;
  mergeable: string | null;
}): 'none' | 'close' | 'build' | 'keep' {
  if (changes === 0) return open ? 'close' : 'none';
  if (!open || !matches) return 'build';
  return mergeable === 'behind' || mergeable === 'dirty' ? 'build' : 'keep';
}

/** The conclusions of a check run that keep a required check from passing. */
const FAILED = new Set(['failure', 'timed_out', 'cancelled', 'action_required', 'startup_failure', 'stale']);

export type Thread = {
  isResolved: boolean;
  path: string | null;
  line: number | null;
  /** its first comment */
  url?: string;
  /** the thread's own id, to reply to and resolve it */
  id?: string;
  /** the login of its first comment's author */
  author?: string;
  /** its first comment's text */
  body?: string;
};

/**
 * The CodeQL "Unpinned tag" finding on a synced workflow is expected: `@main` is deliberate
 * (CLAUDE.md). Nobody answers a bot's PR.
 *
 * @returns whether the thread is that finding, unresolved
 */
export function expectedPinFinding(thread: Thread): boolean {
  return (
    !thread.isResolved &&
    thread.id !== undefined &&
    thread.author === 'github-advanced-security' &&
    (thread.path ?? '').startsWith('.github/workflows/') &&
    /^## CodeQL \/ Unpinned tag for a non-immutable Action/.test(thread.body ?? '')
  );
}

/** The conclusions of a check run that pass a required check. */
const PASSED = new Set(['success', 'skipped', 'neutral']);

/**
 * Sync PR blockers: unresolved threads, failed (not running) required checks. With neither, another
 * rule (code scanning, an approval) may block: names main's rule types.
 *
 * @param state the head's check runs and statuses; `mergeable`, GitHub's
 *   mergeable_state; `ruleTypes`, main's rules' types
 */
export function blockers({
  threads,
  required,
  checkRuns,
  statuses,
  mergeable = null,
  ruleTypes = [],
}: {
  threads: Thread[];
  required: string[];
  checkRuns: { id: number; name: string; status: string; conclusion: string | null }[];
  statuses: { context: string; state: string }[];
  mergeable?: string | null;
  ruleTypes?: string[];
}): string[] {
  const causes = threads
    .filter((thread) => !thread.isResolved)
    .map(
      (thread) =>
        `unresolved review thread on ${thread.path ?? 'the PR'}${thread.line ? `:${thread.line}` : ''}` +
        (thread.url ? ` (${thread.url})` : ''),
    );
  let allPassed = true;
  for (const context of required) {
    const run = newest(checkRuns.filter((r) => r.name === context));
    const status = statuses.find((s) => s.context === context);
    if (
      (run?.status === 'completed' && FAILED.has(run.conclusion ?? '')) ||
      status?.state === 'failure' ||
      status?.state === 'error'
    ) {
      causes.push(`required check "${context}" failed`);
    }
    const passed = (run?.status === 'completed' && PASSED.has(run.conclusion ?? '')) || status?.state === 'success';
    if (!passed) allPassed = false;
  }
  if (mergeable === 'blocked' && causes.length === 0 && allPassed) {
    causes.push(
      'GitHub says it is blocked with every required check passed and no review thread open: ' +
        `look at its merge box; main's rules are ${ruleTypes.length > 0 ? ruleTypes.join(', ') : 'unknown'}`,
    );
  }
  return causes;
}
