// Passes a screenshot run's end on to a newer commit of its PR. visual-shots/start left the run going
// because that commit changes no screen (earlier.ts). So the last job of the run starts one for the
// commit, which reuses these pictures. A failed run fails that commit's row too, as the same
// pictures would fail again.
//
//   node pass-on.ts   (visual-shots/status; env: row.ts's, and PR, RUN_ID, WORKFLOW, RESULTS)

import { ghApi } from '../lib/comment.ts';
import { isMain } from '../lib/entry.ts';
import { CONTEXT, RUN_PREFIX } from '../visual-review/status.ts';
import { compareIn, PICTURES_OF, samePictures } from './earlier.ts';
import { main as postRow } from './row.ts';
import type { Api } from '../lib/comment.ts';

type Env = Record<string, string | undefined>;
type Pull = {
  state: string;
  head: { sha: string; ref: string };
  base: { ref: string };
  merge_commit_sha: string | null;
};

/** Whether the commit's row still waits for the run of `sha`, as visual-shots/start left it. */
function waiting(api: Api, repo: string, commit: string, sha: string): boolean {
  const statuses = api('GET', `repos/${repo}/commits/${commit}/statuses?per_page=100`) as {
    context: string;
    description: string | null;
  }[];
  // Newest first.
  const shown = statuses.find((s) => s.context === CONTEXT)?.description;
  return shown?.startsWith(`${RUN_PREFIX} taking them for ${sha.slice(0, 7)}`) ?? false;
}

/** Starts the newer commit's run, or fails its row. Does nothing when the PR hasn't moved on. */
export function passOn(
  env: Env,
  api: Api,
  { same = samePictures, compare = compareIn, row = postRow } = {},
  log: (line: string) => void = console.log,
): void {
  const { REPO: repo = '', PR: pr, SHA: sha = '', RUN_ID: run = '', WORKFLOW: workflow, APP_TOKEN: token } = env;
  const pull = api('GET', `repos/${repo}/pulls/${pr}`) as Pull;
  const { sha: head, ref } = pull.head;
  if (pull.state !== 'open' || head === sha) return;
  const fail = (DESCRIPTION: string) => row({ ...env, SHA: head, STATE: 'failure', DESCRIPTION }, api, log);
  const unstarted = "the run didn't start: re-run the job that starts it";
  try {
    // A push that changes a screen has started a run of its own.
    if (!same(sha, head, compare(env, api, pull.base.ref))) {
      if (waiting(api, repo, head, sha)) fail(unstarted);
      return;
    }
    const results = JSON.parse(env.RESULTS ?? '[]') as string[];
    const ended = (how: string) => results.includes(how);
    if (ended('failure') && !ended('cancelled')) {
      fail(`the run for ${sha.slice(0, 7)} failed, whose screens are the same: re-run its failed jobs`);
      return;
    }
    const merge = pull.merge_commit_sha;
    const { parents } = (merge ? api('GET', `repos/${repo}/commits/${merge}`) : { parents: [] }) as {
      parents: { sha: string }[];
    };
    // A run the Actions token starts wakes no visual review, so none is started without the app's.
    if (parents[1]?.sha !== head || !token) {
      fail(unstarted);
      return;
    }
    // A cancelled run, or one that took none, left no pictures: the new run takes them.
    const taken = !ended('cancelled') && env.SCREENS !== 'false';
    const inputs = { pr, merge_sha: merge, ui: 'true', ...(taken && { [PICTURES_OF]: run }) };
    api('POST', `repos/${repo}/actions/workflows/${workflow}/dispatches`, { ref, inputs }, { token });
    log(`Started a run for ${head.slice(0, 7)}, which changes no screen${taken ? ', with these pictures' : ''}.`);
  } catch (error) {
    // Only a row left waiting on this run: another commit's own run answers for itself.
    if (waiting(api, repo, head, sha)) fail(unstarted);
    throw error;
  }
}

if (isMain(import.meta.url)) passOn(process.env, ghApi);
