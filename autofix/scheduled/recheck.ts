// The recheck job's bookkeeping (recheck/action.yml): it proves a scheduled
// fix in a job Claude never ran in. Run from a fresh checkout of the
// default branch:
//
//   node recheck.ts apply    DIR (the fixer's artifact), ALLOWED, REFUSED,
//                            REFUSED_LINES: applies DIR/fix.patch after
//                            patch.ts's checks. Step outputs `applied`, and
//                            `result` when it wasn't (the check never runs).
//                            And `sha`, the patch's SHA-256, taken before
//                            the patched tree's code runs. The result of a
//                            patch applied is built by recheck/action.yml
//                            from the check step's outcome and that SHA.
//
// The result leaves this job as a job output, never an artifact: the
// fixer's job ran Claude's npm, and code planted there can upload an
// artifact under any name, this job's included, but can't set another
// job's outputs. It carries the SHA-256 of the patch it checked, so
// publish.ts trusts it only for the patch it is about to push. Its shape:
// { status: "passed" | "failed" | "refused" | "no-patch", exit?, sha?,
// output }, validated again by publish.ts (parseRecheck).

import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { setOutput } from '../../lib/actions.ts';
import { appRoot } from '../../lib/app.ts';
import { isMain } from '../../lib/entry.ts';
import { applyChecked, lines } from './patch.ts';

/** The most lines of the check's output kept, and characters. */
export const MAX_LINES = 200;
export const MAX_CHARS = 20_000;

export type Recheck = {
  status: 'passed' | 'failed' | 'refused' | 'no-patch';
  exit?: number;
  sha?: string;
  /** The findings the check still made on the fix, when it says (the audit's). */
  remaining?: number;
  output: string;
};

/** A patch's SHA-256, as the result names it. */
export function sha256(text: string): string {
  return createHash('sha256').update(text).digest('hex');
}

/** The end of a check's output: its last MAX_LINES lines, at most MAX_CHARS. */
export function tail(text: string): string {
  return text.trimEnd().split('\n').slice(-MAX_LINES).join('\n').slice(-MAX_CHARS);
}

/** A recheck.json's content, or null for anything that isn't one. */
export function parseRecheck(text: string | null): Recheck | null {
  if (text === null) return null;
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return null;
  }
  if (!value || typeof value !== 'object') return null;
  const { status, exit, sha, remaining, output } = value as Record<string, unknown>;
  if (!['passed', 'failed', 'refused', 'no-patch'].includes(String(status))) return null;
  if (typeof output !== 'string') return null;
  return {
    status: status as Recheck['status'],
    ...(Number.isInteger(exit) ? { exit: exit as number } : {}),
    ...(typeof sha === 'string' && /^[0-9a-f]{64}$/.test(sha) ? { sha } : {}),
    ...(Number.isInteger(remaining) && (remaining as number) >= 0
      ? { remaining: remaining as number }
      : {}),
    output: tail(output),
  };
}

/**
 * The CLI, minus process handling. Returns the step outputs.
 */
export function main(
  command: string | undefined,
  env: Record<string, string | undefined>,
  deps: { root?: string; git?: (...args: string[]) => string } = {},
): Record<string, string> {
  const result = (r: Recheck) => JSON.stringify(r);
  if (command === 'apply') {
    const dir = env.DIR;
    if (!dir) throw new Error('DIR is not set');
    const patchFile = path.join(dir, 'fix.patch');
    const patch = existsSync(patchFile) ? readFileSync(patchFile, 'utf8') : null;
    if (patch === null) {
      return {
        applied: 'false',
        result: result({ status: 'no-patch', output: 'The fix left no patch.' }),
      };
    }
    const root = deps.root ?? appRoot();
    const git =
      deps.git ??
      ((...args: string[]) =>
        execFileSync('git', ['-c', 'core.fsmonitor=', '-c', 'core.hooksPath=/dev/null', ...args], {
          cwd: root,
          encoding: 'utf8',
        }));
    const applied = applyChecked(git, patchFile, patch, {
      allowed: lines(env.ALLOWED),
      refused: lines(env.REFUSED),
      refusedLines: lines(env.REFUSED_LINES),
    });
    if (!applied.ok) {
      return {
        applied: 'false',
        result: result({
          status: 'refused',
          sha: sha256(patch),
          output: `The patch was refused, so the check didn't run:\n${applied.problems.map((p) => `- ${p}`).join('\n')}`,
        }),
      };
    }
    return { applied: 'true', sha: sha256(patch) };
  }
  throw new Error('usage: recheck.ts apply');
}

/* c8 ignore start: the CLI's lines, run by recheck/action.yml */
if (isMain(import.meta.url)) {
  for (const [name, value] of Object.entries(main(process.argv[2], process.env))) {
    setOutput(name, value);
  }
}
/* c8 ignore stop */
