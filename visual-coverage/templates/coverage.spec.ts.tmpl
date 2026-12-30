// (A template: sync/manifest.json puts it in each app as coverage.spec.ts.) The one spec taking the
// generated shots (ci#317), with the app's `adapter.ts` beside it.
//
// A screen that does not open fails it, and so does a page rule break (ci#400). Axe runs every
// theme; the other checks once a state.
//
// It records no trace as it runs, to save time. Failed screens are replayed with tracing on.

import { axeViolations, describeViolations } from '../axe-check.ts';
import { describeProblems as describeKeys, keyboardProblems } from '../keys-check.ts';
import { layoutChecks } from '../layout-check.ts';
import { describeProblems as describeMotion, motionProblems } from '../motion-check.ts';
import { adapter } from './adapter.ts';
import { faults, generate, keepingMotion, sharedOf, sliceOf } from './generate.ts';
import { suffixOf } from './record.ts';

// Unset, this one run shoots everything; a workflow that shares a project's shots between
// machines gives each its part ("1/2").
const slice = sliceOf(process.env.VISUAL_CRAWL_SLICE);
// Unset, this run finds the screens itself (`sharedOf` in generate.ts).
const shared = sharedOf(process.env);
// Each part's test has its own name. A job summary reads one name failing in one report, passing in
// another, as a flake.
const searching = shared && 'search' in shared ? ', search' : '';
const part = slice ? `, part ${slice.index} of ${slice.of}` : searching;

// Only this file's test: the handwritten specs keep the config's trace.
adapter.test.use({ trace: 'off' });

let retrace: Awaited<ReturnType<typeof generate>>['retrace'] | undefined;
// After the test, so the failure is reported whatever a replay does. The hook has its own time.
adapter.test.afterEach(async () => {
  await retrace?.(adapter.test.info());
});

adapter.test(
  `generated shots of everything the app offers${part}`,
  { annotation: { type: 'generated' } },
  async ({ page, baseURL }, info) => {
    // A limit only ending a hang. A large app's crawl, shots and checks take about 40 CI minutes with
    // the layout lint. It fits in BoardGames' 60-minute job.
    adapter.test.setTimeout(55 * 60_000);
    const run = await generate(
      page,
      new URL(baseURL ?? 'http://localhost').origin,
      adapter,
      {
        worker: info.parallelIndex,
        suffix: suffixOf(info.project),
        checks: [
          // Motion first, on the page as shot: the keyboard walk closes a dialog with Escape.
          { find: (p) => keepingMotion(p, async () => describeMotion(await motionProblems(p))) },
          { everyTheme: true, find: async (p) => describeViolations(await axeViolations(p, { restick: true })) },
          { find: async (p) => describeKeys(await keyboardProblems(p)) },
          ...layoutChecks(info.outputPath('layout-lint')),
        ],
        slice,
        shared,
      },
    );
    ({ retrace } = run);
    const wrong = faults(run);
    if (wrong) throw new Error(wrong);
  },
);
