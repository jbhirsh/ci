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
// and the check (visual-coverage/cli.ts) decides.

import { adapter } from './adapter.ts';
import { generate } from './generate.ts';
import { suffixOf } from './record.ts';

adapter.test(
  'generated shots of everything the app offers',
  { annotation: { type: 'generated' } },
  async ({ page, baseURL }, info) => {
    // A limit, never the success path: a crawl of a large app takes minutes.
    adapter.test.setTimeout(30 * 60_000);
    await generate(
      page,
      new URL(baseURL ?? 'http://localhost').origin,
      adapter,
      info.parallelIndex,
      suffixOf(info.project),
    );
  },
);
