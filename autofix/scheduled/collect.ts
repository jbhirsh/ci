// The scheduled fixer's bookkeeping around its Claude pass, run from the
// app's checkout:
//
//   node collect.ts crashed   EXECUTION_FILE: step output `retry`, true when
//                             Claude never took a turn (../crash.ts's
//                             crashed()), so action.yml tries once more at
//                             once; a pass that ran and failed was the try.
//   node collect.ts collect   OUT_DIR, REPORT_FILE: leaves in OUT_DIR what
//                             the publish job needs: report.md, and the
//                             working tree's changes as fix.patch (new
//                             files included) when there are any. pr.md or
//                             findings.md are already there, from Claude.
//
// The patch is taken here, not by Claude, so Claude needs no git write of
// its own. It is still hostile: Claude ran `npm` and `npx` in this job, so
// it can write any file here, this script and .git/config included, and
// the job's OIDC request variables reach this step. So git runs with no
// fsmonitor, hooks or external diff, a stale patch is removed first, and
// publish.ts checks the files the patch really changes after applying it,
// not what it says. What planted code could still reach is the job's
// OIDC token, which this job has for the Claude sign-in: a residual risk
// the owner accepted with the plan (jbhirsh/fog-and-frontier#419).
//
//   node collect.ts collect also writes OUT_DIR/log.md, the end of the
//   pass's last result (EXECUTION_FILES, newline-separated), for an issue
//   when the pass left nothing else.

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

/** The working tree's changes against HEAD, new files included, as a binary-safe patch. */
export function treePatch(root: string): string {
  const git = (...args: string[]) =>
    execFileSync(
      'git',
      ['-c', 'core.fsmonitor=', '-c', 'core.hooksPath=/dev/null', '-c', 'diff.external=', ...args],
      { cwd: root, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 },
    );
  const untracked = git('ls-files', '--others', '--exclude-standard', '-z')
    .split('\0')
    .filter(Boolean);
  if (untracked.length > 0) git('add', '--intent-to-add', '--', ...untracked);
  return git('diff', '--no-ext-diff', '--no-textconv', '--binary', 'HEAD');
}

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
    const how = `${String(result?.subtype ?? 'no result')}, ${messages.length} messages`;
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
    writeFileSync(
      path.join(out, 'log.md'),
      passLog((env.EXECUTION_FILES ?? '').split('\n').filter(Boolean)),
    );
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
