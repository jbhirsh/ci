// (A template, not a module of ci: sync/manifest.json puts it in each app as coverage.spec.ts.)
// The one spec that takes the generated shots (ci#317, step 2). Synced into
// each app beside the crawl and run in every visual project, so a generated
// shot is on the phone and the desktop with nothing written. It needs the
// app's own `adapter.ts` beside it, which exports `adapter`: the app's own
// `test` (the one that stubs its API), `themes`, `prepare`, `ready` and
// `shoot`, each a thin call to a helper the app already has (generate.ts
// says what each does).
//
// It never fails on a shot it could not take: generate.ts records the error,
// and the check (visual-coverage/cli.ts) decides. It does fail on a shot whose
// page breaks a rule a handwritten one is held to (ci#400): axe in every theme,
// and the keyboard walk and motion once a state, once all shots are taken.

import { axeViolations, describeViolations } from '../axe-check.ts';
import { describeProblems as describeKeys, keyboardProblems } from '../keys-check.ts';
import { describeProblems as describeMotion, motionProblems } from '../motion-check.ts';
import { adapter } from './adapter.ts';
import { describeBroken, generate, keepingMotion, sliceOf } from './generate.ts';
import { suffixOf } from './record.ts';

// Unset, this one run shoots everything; a workflow that shares a project's shots between
// machines gives each its part ("1/2").
const slice = sliceOf(process.env.VISUAL_CRAWL_SLICE);
// Each part's test has a name of its own: a job summary takes one name failing in one report and
// passing in another for a flake that passed on a re-run.
const part = slice ? `, part ${slice.index} of ${slice.of}` : '';

adapter.test(
  `generated shots of everything the app offers${part}`,
  { annotation: { type: 'generated' } },
  async ({ page, baseURL }, info) => {
    // A limit that only ends a hang, never the success path: a large app's crawl and shots take 17 to 25
    // minutes on a CI runner, and the checks about 8 more. It stays inside the 45 minutes BoardGames' job allows.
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
