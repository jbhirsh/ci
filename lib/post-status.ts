// Posts one commit status from the source the branch rule asks for (status-source.ts).
// - The CI app's token (APP_TOKEN) posts it when the rule names that app, else GH_TOKEN does.
// - A token GitHub refuses (no "Commit statuses: write") falls back to the Actions token.
// Env: REPO, SHA, BRANCH (the rule's branch), CONTEXT, STATE, DESCRIPTION, TARGET_URL.

import { ghApi, type Api } from './comment.ts';
import { isMain } from './entry.ts';
import { postOptions } from './status-source.ts';

export function main(env: Record<string, string | undefined>, api: Api = ghApi, log = console.log) {
  const { REPO = '', SHA = '', BRANCH = 'main', CONTEXT = '', STATE = '', APP_TOKEN } = env;
  if (!REPO || !SHA || !CONTEXT || !STATE) throw new Error('post-status needs REPO, SHA, CONTEXT and STATE');
  const route = `repos/${REPO}/statuses/${SHA}`;
  const body = { state: STATE, context: CONTEXT, description: env.DESCRIPTION, target_url: env.TARGET_URL };
  const options = postOptions(api, REPO, BRANCH, { context: CONTEXT, token: APP_TOKEN, log });
  try {
    api('POST', route, body, options);
  } catch (error) {
    if (!options.token) throw error;
    log(`::warning::The app's token couldn't post "${CONTEXT}", so the Actions token does: ${String(error)}`);
    api('POST', route, body, {});
  }
}

if (isMain(import.meta.url)) main(process.env);
