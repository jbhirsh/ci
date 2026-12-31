// The limits on a PR's mutation run. A run with more than MOST_TO_TEST mutants to test is skipped.
// One still going MOST_MINUTES after its job started is stopped. Either way the job passes with a
// warning, and the weekly sweep tests the same code.
//
// A Stryker reporter, which verdict.ts adds to the PR's config. Stryker reports its plan before the
// first mutant. That is the first point where the number left to test is known.

import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';

export const MOST_TO_TEST = 4000;
export const MOST_MINUTES = 30;

/** Where a run notes why it ended early, for save.ts. */
export const STOPPED = 'reports/stryker-stopped.json';

/** A skipped run's mutants left to test, or the time limit a stopped run reached. */
export type Stopped = { count: number } | { minutes: number };

export const REPORTER = 'size-limit';

function note(why: Stopped) {
  const file = path.join(process.cwd(), STOPPED);
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, JSON.stringify(why));
}

/** Interrupts Stryker as a canceled job would, so it saves what it tested, and exits 0. */
function stop() {
  note({ minutes: MOST_MINUTES });
  process.on('exit', () => {
    process.exitCode = 0;
  });
  process.kill(process.pid, 'SIGINT');
}

export class SizeLimit {
  onMutationTestingPlanReady({ mutantPlans }: { mutantPlans: readonly { plan: string }[] }) {
    const count = mutantPlans.filter(({ plan }) => plan === 'Run').length;
    if (count > MOST_TO_TEST) {
      note({ count });
      // At once: Stryker starts on the mutants as soon as its reporters return.
      process.exit(0);
      return;
    }
    // The action notes when the job started, in seconds.
    const started = Number(process.env.MUTATION_STARTED) * 1000 || Date.now();
    setTimeout(stop, started + MOST_MINUTES * 60_000 - Date.now()).unref();
  }
}

// What Stryker loads a plugin module for (its `declareClassPlugin` returns just this).
export const strykerPlugins = [{ kind: 'Reporter', name: REPORTER, injectableClass: SizeLimit }];
