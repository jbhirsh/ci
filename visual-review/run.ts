// review.ts against GitHub, for the review job: the Actions token (GH_TOKEN)
// for the API, GraphQL and artifact downloads. BOT_PR_TOKEN (UPLOAD_TOKEN)
// reads which account it is, whose upload comments from before ci#144
// count, and turns a Dependabot npm bump's auto-merge on (enable.ts), so
// the merge starts main's workflows: the only thing this job writes with
// it. The hand-off for the attach job (attach.ts) goes into HANDOFF_DIR,
// which action.yml uploads.
//
//   node run.ts   (env: GH_TOKEN, UPLOAD_TOKEN, TARGET (one
//                   matrix entry, JSON), GITHUB_REPOSITORY, DEFAULT_BRANCH,
//                   HANDOFF_DIR; from the app's checkout of main, for
//                   its settings)

import { spawnSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { setOutput } from '../lib/actions.ts';
import { appConfig, appRoot } from '../lib/app.ts';
import { ghApi } from '../lib/comment.ts';
import { PIXELS } from '../lib/pixels.ts';
import { enable } from '../dependabot-merge/enable.ts';
import { downloadShots } from './find.ts';
import { addPage } from './before-after/publish.ts';
import { review } from './review.ts';
import { settings } from './settings.ts';
import { CONTEXT, MAX_DESCRIPTION } from './status.ts';
import type { Io, PageRequest, Target } from './review.ts';
import type { Api } from '../lib/comment.ts';
import { isMain } from '../lib/entry.ts';

/**
 * A matrix entry, checked: it comes from find.ts, but through the
 * workflow's text.
 */
export function parseTarget(text: string): Target {
  const t = JSON.parse(text) as Record<string, unknown>;
  const whole = (n: unknown) => Number.isInteger(n) && Number(n) > 0;
  if ((t.kind === 'pr' || t.kind === 'issue') && whole(t.number) && whole(t.run)) {
    return { kind: t.kind, number: Number(t.number), run: Number(t.run) };
  }
  throw new Error(`not a review target: ${text}`);
}

/** gh with a token. */
export type Gh = (token: string, args: string[]) => string;

/**
 * gh, its stderr passed on to the log and, when it fails, kept on the
 * error, where enable.ts reads whether GitHub refused the token.
 */
function realGh(token: string, args: string[]): string {
  const result = spawnSync('gh', args, {
    encoding: 'utf8',
    env: { ...process.env, GH_TOKEN: token },
    stdio: ['ignore', 'pipe', 'pipe'],
    timeout: 300_000,
  });
  process.stderr.write(result.stderr ?? '');
  if (result.error) throw result.error;
  if (result.status !== 0) {
    throw Object.assign(new Error(`Command failed: gh ${args.join(' ')}`), {
      status: result.status,
      stderr: result.stderr,
    });
  }
  return result.stdout;
}

/**
 * The review's io against GitHub: the Actions token for all of it.
 *
 * @param options handedOff: told when a hand-off is written
 */
export function gitHubIo({
  env,
  repo,
  token,
  gh,
  api,
  handoffDir,
  handedOff,
  page,
}: {
  env: Record<string, string | undefined>;
  repo: string;
  token: string;
  gh: Gh;
  api: Api;
  handoffDir: string;
  handedOff: () => void;
  page?: Io['page'];
}): Io {
  return {
    ...(page ? { page } : {}),
    repo,
    main: env.DEFAULT_BRANCH || 'main',
    api,
    graphql: (query, variables) => {
      const args = ['api', 'graphql', '-f', `query=${query}`];
      for (const [k, v] of Object.entries(variables)) {
        args.push(typeof v === 'number' ? '-F' : '-f', `${k}=${v}`);
      }
      return JSON.parse(gh(token, args)).data;
    },
    artifact: (runId, dir) => downloadShots({ api, gh: (args) => gh(token, args), repo, runId, dir }),
    handoff: (handoff, files) => {
      mkdirSync(handoffDir, { recursive: true });
      for (const { name, bytes } of files) writeFileSync(path.join(handoffDir, name), bytes);
      writeFileSync(path.join(handoffDir, 'attach.json'), JSON.stringify(handoff));
      handedOff();
    },
    uploader: env.UPLOAD_LOGIN ?? '',
    enable: (number) =>
      enable({ GITHUB_REPOSITORY: repo, PR_NUMBER: String(number) }, (args) => gh(token, args), {
        // main() refuses to run without it, so there's no fallback here.
        merge: (args) => gh(env.UPLOAD_TOKEN ?? '', args),
      }),
    pixels: PIXELS,
    now: () => Math.floor(Date.now() / 1000),
    log: console.log,
  };
}

/**
 * @param env
 * @param seams for the tests
 */
export function main(
  env: Record<string, string | undefined>,
  { gh = realGh, api = ghApi, page }: { gh?: Gh; api?: Api; page?: Io['page'] } = {},
) {
  const root = appRoot();
  const s = settings(appConfig('visual-review', root));
  if (!s) throw new Error('.github/ci.json has no visual-review key');
  const repo = env.GITHUB_REPOSITORY ?? '';
  const token = env.GH_TOKEN ?? '';
  const target = parseTarget(env.TARGET ?? '');
  try {
    const upload = env.UPLOAD_TOKEN ?? '';
    if (!upload) {
      throw new Error('BOT_PR_TOKEN is missing: visual review uploads its pictures with it');
    }
    if (!env.HANDOFF_DIR) {
      throw new Error('HANDOFF_DIR is missing: where the hand-off for the attach job goes');
    }
    // Which account it is: an upload counts only from it (describe.ts). The
    // action names it (the repository's owner), sparing a call on the token
    // every workflow of every app shares; run by hand, it is asked.
    const login = (env.UPLOAD_LOGIN || gh(upload, ['api', 'user', '--jq', '.login'])).trim();
    if (!login) throw new Error("BOT_PR_TOKEN's account couldn't be read");
    let handoff = false;
    const io = gitHubIo({
      env: { ...env, UPLOAD_LOGIN: login },
      repo,
      token,
      gh,
      api,
      handoffDir: env.HANDOFF_DIR ?? '',
      handedOff: () => {
        handoff = true;
      },
      page,
    });
    const number = review(target, { s, io });
    setOutput('handoff', String(handoff));
    return number;
  } catch (error) {
    // A required check must never go unreported: a review that can't
    // finish says why on the PR, then fails the job. If saying so fails
    // too, that's logged, and the job still fails with the first error.
    if (target.kind === 'pr') {
      try {
        const run = api('GET', `repos/${repo}/actions/runs/${target.run}`) as { head_sha: string };
        const why = (error as Error).message.replace(/\s+/g, ' ');
        const description = `Visual review failed: ${why}`;
        api('POST', `repos/${repo}/statuses/${run.head_sha}`, {
          state: 'failure',
          context: CONTEXT,
          description:
            description.length <= MAX_DESCRIPTION ? description : `${description.slice(0, MAX_DESCRIPTION - 1)}…`,
        });
      } catch (reporting) {
        console.error(`::warning::Couldn't post the failure status: ${String(reporting)}`);
      }
    }
    throw error;
  }
}

/**
 * The review, then the page it asked for. Without the run's runtime token (a run by hand) no page
 * can be uploaded, and the table goes up without one.
 */
export async function run(
  env: Record<string, string | undefined>,
  seams: Parameters<typeof main>[1] = {},
  { review: first = main, add = addPage } = {},
) {
  const asked: PageRequest[] = [];
  const can = Boolean(env.ACTIONS_RUNTIME_TOKEN && env.ACTIONS_RESULTS_URL);
  first(env, { ...seams, ...(can ? { page: (request) => asked.push(request) } : {}) });
  for (const request of asked) {
    await add({
      request,
      handoffDir: env.HANDOFF_DIR as string,
      repo: env.GITHUB_REPOSITORY as string,
      runId: env.GITHUB_RUN_ID as string,
      attempt: env.GITHUB_RUN_ATTEMPT,
      api: seams.api ?? ghApi,
    });
  }
}

if (isMain(import.meta.url)) {
  await run(process.env);
}
