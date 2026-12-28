// Times a throwaway test with an app's own Vitest, on CI's "Against <app>" jobs. A Vitest that
// stops giving the reporter lines or hooks, or a test's file, then fails here. An app with no Vitest
// has nothing to time yet: sift runs Jest.
//
//     node test-limits/selftest.ts <app's checkout>

import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { isMain } from '../lib/entry.ts';
import { marksIn } from './exceptions.ts';
import { judge } from './judge.ts';
import { type Runner, runTimed } from './run.ts';

const PROBE = [
  "import { spawnSync } from 'node:child_process';",
  "import { beforeAll, expect, it } from 'vitest';",
  'beforeAll(() => {});',
  '// slow-test: a probe',
  "it.each([1])('excused %s', (n) => expect(spawnSync(process.execPath, ['-e', '']).status + n).toBe(1));",
].join('\n');

/** What is wrong with the times this app's Vitest gives, or null. */
export function selftest(app: string, run: Runner = runTimed): string | null {
  const dir = mkdtempSync(path.join(app, 'test-limits-'));
  try {
    writeFileSync(path.join(dir, 'probe.test.mjs'), PROBE);
    writeFileSync(path.join(dir, 'vitest.config.mjs'), "export default { test: { include: ['*.test.mjs'] } };\n");
    const marks = marksIn(PROBE);
    const { status, times } = run(['npx', 'vitest', 'run', '--root', path.basename(dir)], app);
    const good =
      status === 0 && times?.tests.length === 1 && times.tests[0].line === marks[0].line && times.hooks.length === 1;
    if (!good) return `unexpected times from this Vitest (status ${status}): ${JSON.stringify(times)}`;
    const verdict = judge(times, () => marks);
    if (verdict.started.length !== 1) return 'a program a test started went unseen';
    return verdict.over.length === 0 ? null : 'an excused test was judged against the wrong limit';
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/** Runs the self-test on the app at `argv[0]` and returns the exit code. */
export function cli(argv: string[], log: (line: string) => void = console.log, run: Runner = runTimed): number {
  const app = path.resolve(argv[0] ?? '.');
  if (!existsSync(path.join(app, 'node_modules/vitest'))) {
    log('test-limits: no Vitest here, nothing to check');
    return 0;
  }
  const problem = selftest(app, run);
  log(problem ? `::error::test-limits: ${problem}` : 'test-limits: ok');
  return problem ? 1 : 0;
}

/* c8 ignore start: the CLI's lines, run by CI */
if (isMain(import.meta.url)) {
  process.exitCode = cli(process.argv.slice(2));
}
/* c8 ignore stop */
