// (A template, not a module of ci: sync/manifest.json puts it in each app as coverage.spec.ts.) The
// one spec taking the generated shots (ci#317, step 2). It runs in every visual project. It needs
// the app's `adapter.ts` beside it, exporting `adapter`.
//
// A failed shot never fails it, but page rule breaks do (ci#400).
//
// The adapter has the API-stubbing `test`, `themes`, `prepare`, `ready` and `shoot`. Axe runs every
// theme; keyboard and motion once a state.

import { axeViolations, describeViolations } from '../axe-check.ts';
import { describeProblems as describeKeys, keyboardProblems } from '../keys-check.ts';
import { describeProblems as describeMotion, motionProblems } from '../motion-check.ts';
import { adapter } from './adapter.ts';
import { describeBroken, generate, keepingMotion, sliceOf } from './generate.ts';
import { suffixOf } from './record.ts';

// Unset, this one run shoots everything; a workflow that shares a project's shots between
// machines gives each its part ("1/2").
const slice = sliceOf(process.env.VISUAL_CRAWL_SLICE);
// Each part's test has its own name. A job summary reads one name failing in one report, passing in
// another, as a flake.
const part = slice ? `, part ${slice.index} of ${slice.of}` : '';

adapter.test(
  `generated shots of everything the app offers${part}`,
  { annotation: { type: 'generated' } },
  async ({ page, baseURL }, info) => {
    // A limit only ending a hang. A large app's crawl and shots take 17 to 25 CI minutes, checks about 8. It fits
    // in BoardGames' 45-minute job.
    adapter.test.setTimeout(40 * 60_000);
    const { broken } = await generate(
      page,
      new URL(baseURL ?? 'http://localhost').origin,
      adapter,
      info.parallelIndex,
      suffixOf(info.project),
      '.',
      [
        // Motion first, on the page as shot: the keyboard walk closes a dialog with Escape.
        { find: (p) => keepingMotion(p, async () => describeMotion(await motionProblems(p))) },
        { everyTheme: true, find: async (p) => describeViolations(await axeViolations(p)) },
        { find: async (p) => describeKeys(await keyboardProblems(p)) },
      ],
      slice,
    );
    if (Object.keys(broken).length > 0) throw new Error(describeBroken(broken));
  },
);
