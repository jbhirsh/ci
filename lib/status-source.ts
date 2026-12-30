// Which app a required status must come from (ci#435).
// - A screenshot part runs the PR's code and writes the live count with the Actions token.
// - So the branch rule can name another app, the CI app, as the only source of a status.
// - Posters and readers follow the rule, with no setting: an app switches by changing its rule.

import type { Api, ApiOptions } from './comment.ts';
import { pages, ACTIONS_BOT, type Status } from './github.ts';

/** GitHub Actions' own app id, the source a rule names by default. */
const ACTIONS_APP = 15368;

type Rule = {
  parameters?: { required_status_checks?: { context: string; integration_id?: number | null }[] };
};

/**
 * How `branch`'s rule requires each status. It gives undefined for one no rule names. Otherwise it
 * gives the app it must come from, or `any` for Actions and for no source.
 */
export function branchRule(api: Api, repo: string, branch: string) {
  const rules = pages(api, `repos/${repo}/rules/branches/${encodeURIComponent(branch)}`) as Rule[];
  // Only a required-status-checks rule has the parameter.
  const checks = rules.flatMap((r) => r.parameters?.required_status_checks ?? []);
  return (context: string): number | 'any' | undefined => {
    const named = checks.filter((c) => c.context === context);
    if (named.length === 0) return undefined;
    return named.map((c) => c.integration_id).find((id) => id && id !== ACTIONS_APP) ?? 'any';
  };
}

/**
 * The app `branch`'s rule requires `context` from, when that isn't GitHub Actions. Undefined for
 * Actions, for no source, and for a status no rule names.
 */
export function requiredApp(api: Api, repo: string, branch: string, context: string): number | undefined {
  const found = branchRule(api, repo, branch)(context);
  return typeof found === 'number' ? found : undefined;
}

/**
 * The options to post `context` with: the app's token when the rule names an app and there is one.
 * A required check must be reported, so a failed rules read posts with the Actions token.
 */
export function postOptions(
  api: Api,
  repo: string,
  branch: string,
  { context, token, log = console.log }: { context: string; token: string | undefined; log?: (line: string) => void },
): ApiOptions {
  let app: number | undefined;
  try {
    app = requiredApp(api, repo, branch, context);
  } catch (error) {
    log(`::warning::Couldn't read the branch rule, so the Actions token posts "${context}": ${String(error)}`);
    return {};
  }
  if (app === undefined) return {};
  if (token) return { token };
  log(
    `::warning::The branch rule takes "${context}" only from app ${app}, and there is no token for it: ` +
      'give the job the CI app, with "Commit statuses: write"',
  );
  return {};
}

/**
 * Whether a status came from the required source: the Actions bot, or `app`. A status names its
 * app only in its avatar's address (`/in/<app id>`), which GitHub sets and no caller can.
 */
export function fromSource(app: number | undefined) {
  return (status: Status): boolean => {
    if (app === undefined) return status.creator?.login === ACTIONS_BOT;
    const found = /\/in\/(\d+)(?:\?|$)/.exec(status.avatar_url ?? status.creator?.avatar_url ?? '');
    return Number(found?.[1]) === app;
  };
}
