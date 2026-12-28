// Records each program a test file starts, so judge.ts can refuse one in a unit test (ci#483).
// run.ts preloads this into every Node process of the run, by NODE_OPTIONS. Only a Vitest worker
// records, as only it knows the test file. It records rather than throws, so no `catch` hides a
// start. A browser counts, as Playwright starts it as a program. A worker thread doesn't,
// and a program started from inside one goes unseen.

import childProcess from 'node:child_process';
import { appendFileSync } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { promisify } from 'node:util';

export type Start = { file: string; program: string };

const CALLS = ['spawn', 'spawnSync', 'exec', 'execSync', 'execFile', 'execFileSync', 'fork'] as const;
type Call = (...args: unknown[]) => unknown;

/** Makes each call of `target` that starts a program tell `note` its first argument. */
export function watch(target: Record<(typeof CALLS)[number], Call>, note: (program: string) => void) {
  const noted = (real: Call): Call =>
    function (this: unknown, ...args: unknown[]) {
      note(String(args[0]));
      return real.apply(this, args);
    };
  for (const name of CALLS) {
    const real = target[name];
    const wrapped = noted(real);
    // `promisify(exec)` calls this instead, and resolves to another shape without it
    const own = (real as { [promisify.custom]?: Call })[promisify.custom];
    if (own) Object.assign(wrapped, { [promisify.custom]: noted(own) });
    target[name] = wrapped;
  }
}

const out = process.env.TEST_STARTS;
if (out) {
  watch(childProcess as unknown as Record<(typeof CALLS)[number], Call>, (program) => {
    const file = (globalThis as { __vitest_worker__?: { filepath?: string } }).__vitest_worker__?.filepath;
    if (file) appendFileSync(out, `${JSON.stringify({ file, program } satisfies Start)}\n`);
  });
  // so `import { spawn }` sees the wrapped one too
  syncBuiltinESMExports();
}
