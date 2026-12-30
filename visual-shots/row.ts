// Says how a PR's screenshot run stands (visual-shots/start and status), on the verdict's own row,
// `PR / Visual changes`. The run's old row, CONTEXT, is posted only while the branch rule requires it.
// A taken run stays pending on the verdict's row: only the review passes it. One case passes at
// once: SCREENS "false", ui-scope's word that no screen can differ.
// Env: REPO, SHA, BRANCH (the rule's branch), CONTEXT, STATE, DESCRIPTION, TARGET_URL, APP_TOKEN,
// SCREENS, GH_TOKEN.

import { ghApi, type Api } from '../lib/comment.ts';
import { isMain } from '../lib/entry.ts';
import { main as postStatus } from '../lib/post-status.ts';
import { branchRule } from '../lib/status-source.ts';
import { CONTEXT, RUN_PREFIX, status } from '../visual-review/status.ts';
import { names, posting } from '../visual-review/verdict.ts';

type Env = Record<string, string | undefined>;

export function main(env: Env, api: Api = ghApi, log: (line: string) => void = console.log) {
  const { REPO = '', SHA = '', BRANCH = 'main', STATE = '', APP_TOKEN } = env;
  const described = { ...env, DESCRIPTION: `${RUN_PREFIX} ${env.DESCRIPTION}` };
  // A rule that can't be read keeps both rows, as a required one must be reported.
  let old = true;
  let oldVerdict = true;
  // Unread, the app's token is tried: a rule pinned to the app counts no other.
  let app: number | 'unread' | undefined = 'unread';
  try {
    old = branchRule(api, REPO, BRANCH)(env.CONTEXT ?? '') !== undefined;
    const how = posting(api, REPO, BRANCH);
    [oldVerdict, app] = [how.old, how.app];
  } catch (error) {
    log(`::warning::Couldn't read the branch rule, so both rows are posted: ${String(error)}`);
  }
  if (typeof app === 'number' && !APP_TOKEN) {
    log(
      `::warning::The branch rule takes "${CONTEXT}" only from app ${app}, and there is no token for it: ` +
        'give the job the CI app, with "Commit statuses: write"',
    );
  }
  const token = app === undefined ? undefined : APP_TOKEN;
  // Never as given on the verdict's own row: a caller may name it, and a success there passes the PR.
  if (old && env.CONTEXT !== CONTEXT) postStatus(described, api, log);
  const route = `repos/${REPO}/statuses/${SHA}`;
  const post = (body: Record<string, unknown>) => {
    try {
      api('POST', route, body, token ? { token } : {});
    } catch (error) {
      if (!token) throw error;
      log(
        `::warning::The app's token couldn't post "${body.context as string}", so the Actions token does: ${String(error)}`,
      );
      api('POST', route, body, {});
    }
  };
  const state = STATE === 'success' ? 'pending' : STATE;
  const running = { state, description: described.DESCRIPTION };
  if (env.SCREENS !== 'false') {
    post({ ...running, context: CONTEXT, target_url: env.TARGET_URL });
    return;
  }
  // The review's own words for a run with no screenshots. It posts under each name it would, and so
  // does a failure, which the pass must not outlive.
  const pull = { bot: false, autoMerge: false, approval: 'missing' } as const;
  const verdict = state === 'failure' ? running : status({ result: { kind: 'no-shots' }, pull, shown: 0 });
  for (const context of names({ old: oldVerdict })) post({ ...verdict, context, target_url: env.TARGET_URL });
}

/* c8 ignore next: the CLI's line, run by the actions */
if (isMain(import.meta.url)) main(process.env);
