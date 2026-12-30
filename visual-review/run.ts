// review.ts against GitHub, for the review job. GH_TOKEN (Actions) does API, GraphQL and downloads.
// BOT_PR_TOKEN (UPLOAD_TOKEN) names an account and enables Dependabot auto-merge. APP_TOKEN, the
// CI app's, posts `PR / Visual changes` when the branch rule names that app.
//
//     node run.ts
//
// It reads GH_TOKEN, UPLOAD_TOKEN, APP_TOKEN, TARGET (one matrix entry, JSON), GITHUB_REPOSITORY,
// DEFAULT_BRANCH and HANDOFF_DIR. It runs from the app's main checkout, for its settings.

import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { setOutput } from '../lib/actions.ts';
import { appConfig, appRoot } from '../lib/app.ts';
import { ghApi } from '../lib/comment.ts';
import { PIXELS } from '../lib/pixels.ts';
import { enable } from '../dependabot-merge/enable.ts';
import { downloadShots, isDescriptionRun, tickEdit } from './find.ts';
import { addPage } from './before-after/publish.ts';
import { review } from './review.ts';
import { settings } from './settings.ts';
import { MAX_DESCRIPTION } from './status.ts';
import { names, posting } from './verdict.ts';
import type { Posting } from './verdict.ts';
import type { Io, PageRequest, Target } from './review-types.ts';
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

/**
 * Whether the job's event may be only a tick or untick of Screens approved. A start from the
 * description's job (start.ts), like its finish, doesn't say what was edited. So review.ts answers
 * from the last status where that is safe.
 */
export function ticked(env: Record<string, string | undefined>) {
  const name = env.GITHUB_EVENT_NAME;
  const known = name === 'workflow_run' || name === 'workflow_dispatch' || name?.startsWith('pull_request');
  if (!env.GITHUB_EVENT_PATH || !known) return false;
  const payload = JSON.parse(readFileSync(env.GITHUB_EVENT_PATH, 'utf8')) as Record<string, unknown> & {
    inputs?: { pr?: unknown };
    workflow_run: Parameters<typeof isDescriptionRun>[0];
  };
  if (name === 'workflow_dispatch') return typeof payload.inputs?.pr === 'string';
  return name === 'workflow_run' ? isDescriptionRun(payload.workflow_run) : tickEdit(payload);
}

/** gh with a token. */
export type Gh = (token: string, args: string[]) => string;

/**
 * gh, stderr passed to the log and, on failure, kept on the error, where enable.ts reads token
 * refusals.
 */
function realGh(token: string, args: string[]): string {
  const result = spawnSync('gh', args, {
    encoding: 'utf8',
    env: { ...process.env, GH_TOKEN: token },
    stdio: ['ignore', 'pipe', 'pipe'],
    timeout: 300_000,
  });
  // A command that couldn't start printed nothing, whatever the types say.
  process.stderr.write((result as { stderr: string | null }).stderr ?? '');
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
 * The review's io against GitHub, on the Actions token but for `appToken`. Turning auto-merge on
 * uses BOT_PR_TOKEN, so the merge starts main's workflows. action.yml uploads HANDOFF_DIR.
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
  let asked: Posting | undefined;
  const rule = () => (asked ??= posting(api, repo, env.DEFAULT_BRANCH || 'main'));
  return {
    ...(page ? { page } : {}),
    repo,
    main: env.DEFAULT_BRANCH || 'main',
    api,
    // Read once, and only when a status is read or posted.
    statusApp: () => rule().app,
    oldName: () => rule().old,
    ...(env.APP_TOKEN ? { appToken: env.APP_TOKEN } : {}),
    graphql: (query, variables) => {
      const args = ['api', 'graphql', '-f', `query=${query}`];
      for (const [k, v] of Object.entries(variables)) {
        args.push(typeof v === 'number' ? '-F' : '-f', `${k}=${String(v)}`);
      }
      return (JSON.parse(gh(token, args)) as { data: unknown }).data;
    },
    artifact: (runId, dir) => downloadShots({ api, gh: (args) => gh(token, args), repo, runId, dir }),
    handoff: (handoff, files) => {
      mkdirSync(handoffDir, { recursive: true });
      for (const { name, bytes } of files) writeFileSync(path.join(handoffDir, name), bytes);
      writeFileSync(path.join(handoffDir, 'attach.json'), JSON.stringify(handoff));
      handedOff();
    },
    ...(ticked(env) ? { ticked: true } : {}),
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

type Failed = { api: Api; env: Record<string, string | undefined>; repo: string; run: number };

/** A required check must never go unreported. An unfinishable review says why on the PR, then fails. */
function reportFailure({ api, env, repo, run: id }: Failed, error: unknown) {
  // A failure to say so is logged, keeping the first error.
  try {
    const run = api('GET', `repos/${repo}/actions/runs/${id}`) as { head_sha: string };
    const why = (error as Error).message.replace(/\s+/g, ' ');
    const description = `Visual review failed: ${why}`;
    const route = `repos/${repo}/statuses/${run.head_sha}`;
    // a rule that can't be read still gets both names, from the Actions token
    let rule: Posting = { app: undefined, old: true };
    try {
      rule = posting(api, repo, env.DEFAULT_BRANCH || 'main');
    } catch (unread) {
      console.log(`::warning::Couldn't read the branch rule, so the Actions token posts: ${String(unread)}`);
    }
    for (const context of names(rule)) {
      const body = {
        state: 'failure',
        context,
        description:
          description.length <= MAX_DESCRIPTION ? description : `${description.slice(0, MAX_DESCRIPTION - 1)}…`,
      };
      if (rule.app !== undefined && env.APP_TOKEN) api('POST', route, body, { token: env.APP_TOKEN });
      else api('POST', route, body);
    }
  } catch (reporting) {
    console.error(`::warning::Couldn't post the failure status: ${String(reporting)}`);
  }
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
    // The account; uploads count only from it (describe.ts). The action passes the repository
    // owner, sparing calls on the workflow-shared token; hand runs ask.
    const login = (env.UPLOAD_LOGIN || gh(upload, ['api', 'user', '--jq', '.login'])).trim();
    if (!login) throw new Error("BOT_PR_TOKEN's account couldn't be read");
    let handoff = false;
    const io = gitHubIo({
      env: { ...env, UPLOAD_LOGIN: login },
      repo,
      token,
      gh,
      api,
      handoffDir: env.HANDOFF_DIR,
      handedOff: () => {
        handoff = true;
      },
      page,
    });
    const number = review(target, { s, io });
    setOutput('handoff', String(handoff));
    return number;
  } catch (error) {
    // A required check must never go unreported. An unfinishable review says why on the PR, then
    // fails. A failure to say so is logged, keeping the first error.
    if (target.kind === 'pr') reportFailure({ api, env, repo, run: target.run }, error);
    throw error;
  }
}

/**
 * The review, then its requested page. Without the run's runtime token (by hand) no page uploads;
 * the table goes without.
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
