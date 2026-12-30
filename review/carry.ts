// Claude Review carry-over: later pushes skip files already read with unchanged diffs. coverage.ts
// still requires the rest in full.
//
// CLI, run from the app's checkout:
//
//     node carry.ts plan   reads restored RECORD, writes PLAN: files to read with patch-ids,
//                          carried ones with commits. Outputs `carried` and `removed`
//                          (coverage.ts's CARRIED, REMOVED), one per line.
//     node carry.ts save   writes RECORD from PLAN, only after all planned reads (action.yml).
//
// Both take RECORD, PLAN paths. plan: BASE_REF (default `main`), CONFIG_REF (as render.ts). save:
// HEAD_SHA (PR head).

import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { setOutput, summary } from '../lib/actions.ts';
import { appRoot } from '../lib/app.ts';
import { filesToRead } from './coverage.ts';
import { reviewSettings } from './settings.ts';
import { isMain } from '../lib/entry.ts';
import { must } from '../lib/must.ts';

// The record is kept in a per-PR Actions cache, not the summary comment, which each pass
// rewrites. Still untrusted: parsed whole or dropped, never run.
export const RECORD_VERSION = 1;
/** More than any PR will have; a record past it is not one we wrote. */
const MAX_FILES = 20000;
const HEX = /^[0-9a-f]+$/;

export type Entry = {
  /** the file's patch-id when it was read */
  patchId: string;
  /** the PR's head commit when it was read */
  sha: string;
};
export type ReviewRecord = {
  version: number;
  /** see contextHash */
  context: string;
  files: Record<string, Entry>;
};
export type Plan = {
  context: string;
  /** every file the review must cover */
  patchIds: Record<string, string | null>;
  /** the ones it needn't read again */
  carried: Record<string, Entry>;
};

function git(root: string, args: string[], input?: string): string {
  return execFileSync('git', ['-C', root, '--literal-pathspecs', ...args], {
    encoding: 'utf8',
    input,
    stdio: ['pipe', 'pipe', 'ignore'],
    maxBuffer: 256 * 1024 * 1024,
  });
}

/**
 * The PR's changed files, as action.yml lists them for coverage.ts, or only the `deleted` ones
 * (renames found).
 */
export function changedFiles({
  root,
  base,
  deleted = false,
}: {
  root: string;
  base: string;
  deleted?: boolean;
}): string[] {
  const filter = deleted ? ['--diff-filter=D'] : [];
  return git(root, ['diff', '--name-only', '-z', '-M', ...filter, `origin/${base}...HEAD`])
    .split('\0')
    .filter(Boolean);
}

/**
 * One file's patch-id in the PR's diff, or null with no diff: it is then never carried over.
 */
export function patchId(file: string, { root, base }: { root: string; base: string }): string | null {
  // patch-id ignores line numbers and blob hashes, so it survives rebase, squash, force-push and a
  // moving base. `--verbatim`, not `--stable`, which strips whitespace: YAML or Python indentation
  // edits must be re-read. Context lines count.
  const diff = git(root, ['diff', '-M', `origin/${base}...HEAD`, '--', file]);
  if (!diff) return null;
  const id = git(root, ['patch-id', '--verbatim'], diff).split(' ')[0];
  return id && HEX.test(id) ? id : null;
}

/**
 * The hash a record is kept under: a record made under another is void.
 */
export function contextHash({ base }: { base: string }): string {
  // Only these two void a record. The owner's choice, as prompts and rules change most days
  // (BoardGames#461 paid about $5 of $7.58 on such re-reads).
  return createHash('sha256')
    .update(JSON.stringify([RECORD_VERSION, base]))
    .digest('hex');
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * A record read back, or null when missing or not exactly this module's shape: then all is read.
 */
export function parseRecord(text: string | null): ReviewRecord | null {
  let value: unknown = null;
  try {
    value = JSON.parse(text ?? '');
  } catch {
    // Not JSON: no record, as for any other value that isn't one.
  }
  if (!isObject(value) || value.version !== RECORD_VERSION) return null;
  const { context, files } = value;
  if (typeof context !== 'string' || context.length !== 64 || !HEX.test(context)) return null;
  if (!isObject(files)) return null;
  const entries = Object.entries(files);
  if (entries.length > MAX_FILES) return null;
  const out: Record<string, Entry> = {};
  for (const [file, entry] of entries) {
    if (!file || file.includes('\0') || !isObject(entry)) return null;
    const { patchId: id, sha } = entry;
    if (typeof id !== 'string' || !/^[0-9a-f]{40}$|^[0-9a-f]{64}$/.test(id)) return null;
    if (typeof sha !== 'string' || !/^[0-9a-f]{40}$|^[0-9a-f]{64}$/.test(sha)) return null;
    out[file] = { patchId: id, sha };
  }
  return { version: RECORD_VERSION, context, files: out };
}

/**
 * Which files may be carried over: those whose patch-id is the one a
 * completed review read, under the same context.
 */
export function plan(patchIds: Record<string, string | null>, record: ReviewRecord | null, context: string): Plan {
  // Deleted files are left out, as a diff listing covers them (coverage.ts). The plan step names
  // them in `removed`; if it fails, they are read like any other.
  const carried: Record<string, Entry> = {};
  if (record && record.context === context) {
    for (const [file, id] of Object.entries(patchIds)) {
      const entry = Object.hasOwn(record.files, file) ? record.files[file] : undefined;
      if (id !== null && entry?.patchId === id) carried[file] = entry;
    }
  }
  return { context, patchIds, carried };
}

/**
 * The record after a full review: each file read at this head, and each carried one as it was.
 */
export function nextRecord(done: Plan, head: string): ReviewRecord {
  const files: Record<string, Entry> = {};
  for (const [file, id] of Object.entries(done.patchIds)) {
    if (id === null) continue;
    files[file] = must(Object.hasOwn(done.carried, file) ? done.carried[file] : { patchId: id, sha: head });
  }
  return { version: RECORD_VERSION, context: done.context, files };
}

/**
 * A plan file read back, checked like a record; null when bad, carrying nothing.
 */
export function readPlan(file: string | undefined): Plan | null {
  let value: unknown = null;
  try {
    value = JSON.parse(readFileSync(file ?? '', 'utf8'));
  } catch {
    // Missing or not JSON: no plan, as for any other value that isn't one.
  }
  if (!isObject(value) || !isObject(value.patchIds) || !isObject(value.carried)) return null;
  const record = parseRecord(JSON.stringify({ version: RECORD_VERSION, context: value.context, files: value.carried }));
  const ids = Object.entries(value.patchIds);
  if (!record || !ids.every(([, id]) => id === null || (typeof id === 'string' && HEX.test(id)))) return null;
  return {
    context: record.context,
    patchIds: Object.fromEntries(ids) as Record<string, string | null>,
    carried: record.files,
  };
}

function readOrNull(file: string | undefined): string | null {
  try {
    return readFileSync(file ?? '', 'utf8');
  } catch {
    return null;
  }
}

/**
 * The context of this run: the base branch's name (contextHash).
 */
export function currentContext({ base }: { base: string }): string {
  return contextHash({ base });
}

/**
 * The job summary's note on what was carried over, and how many deleted
 * files a listing covers.
 */
export function summaryNote(p: Plan, deleted = 0): string {
  const carried = Object.entries(p.carried);
  const total = Object.keys(p.patchIds).length;
  const gone = deleted > 0 ? ` (and ${deleted} deleted, which a listing of the diff covers)` : '';
  if (carried.length === 0) return `Claude Review: all ${total} changed file(s) to be read${gone}.`;
  const lines = carried.map(([file, e]) => `- \`${file}\`, read at ${e.sha.slice(0, 7)}`);
  return [
    `Claude Review: ${carried.length} of ${total} changed file(s) carried over from earlier reviews (same patch-id), ${total - carried.length} to read${gone}:`,
    '',
    ...lines,
  ].join('\n');
}

/**
 * The CLI, minus process handling.
 *
 * @returns the job summary's note, the files carried over and the files the PR
 *   deletes (for coverage.ts's CARRIED and REMOVED)
 */
export function main(
  command: string | undefined,
  env: Record<string, string | undefined>,
  root: string,
): { note: string; carried: string[]; removed: string[] } {
  const recordFile = env.RECORD;
  const planFile = env.PLAN;
  if (!recordFile || !planFile) throw new Error('RECORD and PLAN must be set');
  if (command === 'plan') {
    const base = env.BASE_REF || 'main';
    const ref = env.CONFIG_REF || undefined;
    const { skip } = reviewSettings({ root, ref });
    const removed = filesToRead(changedFiles({ root, base, deleted: true }), skip);
    const gone = new Set(removed);
    const files = filesToRead(changedFiles({ root, base }), skip).filter((f) => !gone.has(f));
    const ids = Object.fromEntries(files.map((f) => [f, patchId(f, { root, base })]));
    const context = currentContext({ base });
    const p = plan(ids, parseRecord(readOrNull(recordFile)), context);
    mkdirSync(path.dirname(planFile), { recursive: true });
    writeFileSync(planFile, JSON.stringify(p));
    return { note: summaryNote(p, removed.length), carried: Object.keys(p.carried), removed };
  }
  if (command === 'save') {
    const p = readPlan(planFile);
    const head = env.HEAD_SHA ?? '';
    if (!p || !/^[0-9a-f]{40}$|^[0-9a-f]{64}$/.test(head)) {
      throw new Error('no plan to save, or HEAD_SHA is not a commit');
    }
    mkdirSync(path.dirname(recordFile), { recursive: true });
    writeFileSync(recordFile, JSON.stringify(nextRecord(p, head)));
    return { note: '', carried: [], removed: [] };
  }
  throw new Error('usage: carry.ts plan|save');
}

if (isMain(import.meta.url)) {
  const { note, carried, removed } = main(process.argv[2], process.env, appRoot());
  if (note) summary(note);
  if (process.argv[2] === 'plan') {
    setOutput('carried', carried.join('\n'));
    setOutput('removed', removed.join('\n'));
  }
}
