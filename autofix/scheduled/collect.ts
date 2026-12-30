// The scheduled fixer's bookkeeping, run from the app's checkout:
//
//     node collect.ts crashed   EXECUTION_FILE: output `retry` if Claude never took a turn
//     node collect.ts collect   OUT_DIR, REPORT_FILE: report.md, fix.patch, log.md
//
// Claude can write any file here, so the patch is hostile. publish.ts checks
// what it changes.

import { execFileSync } from 'node:child_process';
import { copyFileSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { setOutput } from '../../lib/actions.ts';
import { appRoot } from '../../lib/app.ts';
import { isMain } from '../../lib/entry.ts';
import { lastResult } from '../../review/sdk.ts';
import { crashed } from '../crash.ts';

/** The most of the pass's last words kept for an issue. */
export const MAX_LOG = 3000;

function readOrNull(file: string | undefined): string | null {
  if (!file) return null;
  try {
    return readFileSync(file, 'utf8');
  } catch {
    return null;
  }
}

// Claude needs no git write of its own. Git runs without fsmonitor, hooks or external diff, and a stale patch
// is removed first. Planted code could still reach the job's OIDC token, an accepted risk
// (jbhirsh/fog-and-frontier#419).

/** The working tree's changes against HEAD, new files included, as a binary-safe patch. */
export function treePatch(root: string): string {
  const git = (...args: string[]) =>
    execFileSync('git', ['-c', 'core.fsmonitor=', '-c', 'core.hooksPath=/dev/null', '-c', 'diff.external=', ...args], {
      cwd: root,
      encoding: 'utf8',
      maxBuffer: 64 * 1024 * 1024,
    });
  const untracked = git('ls-files', '--others', '--exclude-standard', '-z').split('\0').filter(Boolean);
  if (untracked.length > 0) git('add', '--intent-to-add', '--', ...untracked);
  return git('diff', '--no-ext-diff', '--no-textconv', '--binary', 'HEAD');
}

// log.md is the end of the pass's last result (EXECUTION_FILES), for an issue when nothing else was left.

/** The end of the last pass's result text, from its execution files. */
export function passLog(files: string[]): string {
  for (const file of [...files].reverse()) {
    const text = readOrNull(file);
    if (text === null) continue;
    let messages: unknown;
    try {
      messages = JSON.parse(text);
    } catch {
      continue;
    }
    if (!Array.isArray(messages)) continue;
    const result = lastResult(messages);
    const words = typeof result?.result === 'string' ? result.result : '';
    const how = `${String((result?.subtype as string | undefined) ?? 'no result')}, ${messages.length} messages`;
    return `${how}\n\n${words.slice(-MAX_LOG)}`.trim();
  }
  return 'The pass left no execution file.';
}

/**
 * The CLI, minus process handling.
 */
export function main(
  command: string | undefined,
  env: Record<string, string | undefined>,
  root: string,
): Record<string, string> {
  if (command === 'crashed') {
    return { retry: String(crashed(readOrNull(env.EXECUTION_FILE))) };
  }
  if (command === 'collect') {
    const out = env.OUT_DIR;
    if (!out) throw new Error('OUT_DIR is not set');
    mkdirSync(out, { recursive: true });
    // Only this step writes the patch: one Claude left there is dropped.
    rmSync(path.join(out, 'fix.patch'), { force: true });
    writeFileSync(path.join(out, 'log.md'), passLog((env.EXECUTION_FILES ?? '').split('\n').filter(Boolean)));
    if (env.REPORT_FILE) copyFileSync(env.REPORT_FILE, path.join(out, 'report.md'));
    const patch = treePatch(root);
    if (patch.trim()) writeFileSync(path.join(out, 'fix.patch'), patch);
    return { changed: String(Boolean(patch.trim())) };
  }
  throw new Error('usage: collect.ts crashed|collect');
}

/* c8 ignore start: the CLI's lines, run by action.yml */
if (isMain(import.meta.url)) {
  for (const [name, value] of Object.entries(main(process.argv[2], process.env, appRoot()))) {
    setOutput(name, value);
  }
}
/* c8 ignore stop */
