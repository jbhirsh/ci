/**
 * Proves a branch changes comments only (ci#417):
 *
 *   node comment-only/check.ts <base> [head]
 *
 * Run it in the repo to check. It compares the merge base of `base` with `head` (HEAD unless
 * given), lists each file that changes more than comments, and exits 1 when there is one.
 */
import { isMain } from '../lib/entry.ts';
import { appRoot } from '../lib/app.ts';
import { codeChanges, gitIn } from './git.ts';

/** Runs the check and returns the exit code. */
export function cli(argv: string[], root = appRoot(), log: (line: string) => void = console.log): number {
  const [base, head = 'HEAD'] = argv;
  if (!base) {
    log('Usage: check.ts <base> [head]');
    return 2;
  }
  const from = gitIn(root)(['merge-base', base, head]).trim();
  const changed = codeChanges(root, from, head);
  for (const file of changed) log(`${file}: changes more than comments`);
  log(
    changed.length === 0
      ? 'comment-only: only comments changed.'
      : `comment-only: ${changed.length} file(s) change code.`,
  );
  return changed.length === 0 ? 0 : 1;
}

if (isMain(import.meta.url)) process.exitCode = cli(process.argv.slice(2));
