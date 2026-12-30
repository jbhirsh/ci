// The sync's publish step: the only one holding the token. It runs no app code.

import path from 'node:path';
import { SETTINGS_FILE } from '../lib/app.ts';
import { pages } from '../lib/github.ts';
import { CI_ROOT } from './manifest.ts';
import { BRANCH, blockers, CI_REPO, decide, PR_TITLE, prBody } from './plan.ts';
import type { Companion } from './manifest.ts';
import type { Change } from './plan.ts';
import type { Api } from '../lib/comment.ts';
import { must } from '../lib/must.ts';
import { SECRET, tokenEnv, build } from './git.ts';
import type { Git } from './git.ts';
import { openPull, compare, holdsExactly, guard, rulesOf, deleteBranch, openNew, readSettingsAt } from './github.ts';
import type { Pull, Expected } from './github.ts';
import { autoMerge, autoMergeOff, threadsOf, answerExpected } from './merge.ts';
import type { Graphql } from './merge.ts';
import { appOf, shaOf, planFor, readPrepared, notText } from './prepare.ts';

/** An error that also carries what the run had done, so main's log says it first. */
function withDone(error: unknown, done: string[]) {
  const out = error instanceof Error ? error : new Error(String(error));
  (out as Error & { done?: string[] }).done = done;
  return out;
}

/** The app's file at `base`, or null. One that isn't UTF-8 text is refused, not compared lossily. */
function appReader(git: Git, base: string, app: string): (file: string) => Buffer | null {
  // Every synced file is text, read as UTF-8. One with a replacement character is refused, as
  // prepare does.
  return (file) => {
    let text: string;
    try {
      text = git(['cat-file', 'blob', `${base}:${file}`]);
    } catch {
      return null;
    }
    if (text.includes('\uFFFD')) throw notText(file, app);
    return Buffer.from(text, 'utf8');
  };
}

/** What the branch must change, and to what, checked against what prepare wrote. */
function expectedOf({
  app,
  changes,
  prepared,
  base,
}: {
  app: string;
  changes: Change[];
  prepared: ReturnType<typeof readPrepared>;
  base: string;
}) {
  const expected: Expected = new Map(
    changes.map((change) => [change.path, change.status === 'removed' ? null : change.bytes]),
  );
  const companions = changes.flatMap((change) => change.companions);
  const withSettings = changes.filter((change) => change.companions.length > 0);
  if (withSettings.length === 0) return { expected, companions };
  if (prepared.appSha !== base) {
    throw new Error(
      `jbhirsh/${app}'s main moved (${prepared.appSha.slice(0, 7)} → ${base.slice(0, 7)}) after ` +
        `prepare wrote its ${SETTINGS_FILE}: nothing was pushed; dispatch the sync again.`,
    );
  }
  for (const change of withSettings) {
    if (prepared.settings[change.path] === undefined) {
      throw new Error(`prepare wrote no ${SETTINGS_FILE} for ${change.path}, which adds companions`);
    }
  }
  expected.set(SETTINGS_FILE, Buffer.from(must(prepared.settings[(withSettings.at(-1) as Change).path])));
  return { expected, companions };
}

/** Nothing to sync and no PR: a branch a closed PR or a failed run left is deleted. */
function nothingToSync({ api, repo, app, stale }: { api: Api; repo: string; app: string; stale: boolean }) {
  if (!stale) return [`${app}: every synced file matches ${CI_REPO}; no PR open.`];
  deleteBranch(api, repo);
  return [`${app}: every synced file matches ${CI_REPO}; deleted a stale ${BRANCH}.`];
}

/** Closes a PR that has nothing left to sync. */
function closePull({
  api,
  repo,
  app,
  ciSha,
  number,
}: {
  api: Api;
  repo: string;
  app: string;
  ciSha: string;
  number: number;
}) {
  api('POST', `repos/${repo}/issues/${number}/comments`, {
    body: `Every synced file in this repo matches [${CI_REPO}@${ciSha.slice(0, 7)}](https://github.com/${CI_REPO}/commit/${ciSha}) again, so this PR has nothing left to sync.`,
  });
  api('PATCH', `repos/${repo}/pulls/${number}`, { state: 'closed' });
  deleteBranch(api, repo);
  return [`${app}: closed #${number}: every synced file matches ${CI_REPO} again.`];
}

type Publishing = {
  api: Api;
  graphql: Graphql;
  git: Git;
  url: string;
  token: string;
  repo: string;
  app: string;
  ciSha: string;
  env: Record<string, string | undefined>;
};

type Leaving = {
  /** whether this run pushed the head */
  fresh: boolean;
  base: string;
  head: string;
  pull: Pull | null;
  lines: string[];
  changes: Change[];
  expected: Expected;
  companions: Companion[];
  settingsText: string;
};

/** Guards the head the run leaves, then opens or rewrites the sync PR: the PR. */
function settlePull(
  { api, graphql, git, url, token, repo, app, ciSha, env }: Publishing,
  { fresh, base, head, pull, lines, changes, expected, companions, settingsText }: Leaving,
): Pull {
  // Every run guards the head it leaves, kept or new. A later push (a mode change, say) can hold
  // the same bytes.
  const guardBase = fresh ? base : compare(api, repo, base, head).merge_base_commit.sha;
  const problems = guard({
    api,
    repo,
    base: guardBase,
    head,
    commits: changes.length,
    expected,
    settingsBefore: fresh ? settingsText : readSettingsAt(api, repo, guardBase),
    companions,
  });
  if (problems.length > 0) {
    if (!fresh && (pull as Pull).auto_merge) autoMergeOff(graphql, pull as Pull);
    throw new Error(
      `${app}: the guard refused ${BRANCH} at ${head.slice(0, 7)}; auto-merge is off:\n  - ${problems.join('\n  - ')}`,
    );
  }

  if (fresh) {
    const body = prBody({ ciSha, runUrl: env.RUN_URL, changes });
    let number = pull?.number;
    if (number) {
      api('PATCH', `repos/${repo}/pulls/${number}`, { title: PR_TITLE, body });
      lines.push(`${app}: rewrote #${number}'s description.`);
    } else {
      number = openNew(api, repo, body, () =>
        git(['push', '--atomic', `--force-with-lease=refs/heads/${BRANCH}:${head}`, url, `:refs/heads/${BRANCH}`], {
          env: tokenEnv(token),
        }),
      );
      lines.push(`${app}: opened #${number}.`);
    }
    pull = api('GET', `repos/${repo}/pulls/${number}`) as Pull;
  }
  return pull as Pull;
}

/** Sets auto-merge on the PR, and throws naming what blocks it from merging. */
function reportPull(
  {
    api,
    graphql,
    repo,
    app,
    autoMergeOn,
  }: { api: Api; graphql: Graphql; repo: string; app: string; autoMergeOn: boolean },
  { fresh, head, pull, lines }: { fresh: boolean; head: string; pull: Pull; lines: string[] },
) {
  const current = pull;
  if (current.draft) {
    lines.push(`${app}: #${current.number} is a draft, so auto-merge stays off until it is marked ready.`);
  } else if (!autoMergeOn) {
    if (current.auto_merge) autoMergeOff(graphql, current);
    lines.push(`${app}: #${current.number} is left for a person to merge: this run's auto-merge is off.`);
  } else if (fresh || !current.auto_merge) {
    lines.push(`${app}: #${current.number}: ${autoMerge({ api, graphql, repo, pull: current, head })}.`);
  } else {
    lines.push(`${app}: #${current.number} already holds these files; left as it is.`);
  }

  // A head pushed this run has no results yet: only its threads count. Nothing waits: a PR stuck
  // later is reported next run. A still-running check is no cause.
  const rules = fresh ? { required: [], types: [] } : rulesOf(api, repo);
  const open = answerExpected(graphql, threadsOf(graphql, repo, current.number));
  if (open.said.length > 0) {
    lines.push(
      `${app}: #${current.number}: answered and resolved CodeQL's expected "unpinned tag" thread(s) on ${open.said.join(', ')}.`,
    );
  }
  const causes = blockers({
    threads: open.threads,
    required: rules.required,
    checkRuns: fresh
      ? []
      : (pages(api, `repos/${repo}/commits/${head}/check-runs`, 'check_runs') as {
          id: number;
          name: string;
          status: string;
          conclusion: string | null;
        }[]),
    statuses: fresh
      ? []
      : (
          api('GET', `repos/${repo}/commits/${head}/status?per_page=100`) as {
            statuses: { context: string; state: string }[];
          }
        ).statuses,
    mergeable: fresh ? null : (current.mergeable_state ?? null),
    ruleTypes: rules.types,
  });
  if (causes.length > 0) {
    throw new Error(causes.map((cause) => `${app}: ${BRANCH} is blocked: ${cause}`).join('\n'));
  }
}

/**
 * The step with the token, running no app code. It opens, rebuilds, leaves or closes the sync PR,
 * then fails naming any merge blocker.
 *
 * @param env APP, CI_SHA, GH_TOKEN, SYNC_OUT, RUN_URL, AUTO_MERGE ('false': person merges)
 * @param deps `remote`, `ciRoot`
 * @returns what happened
 */
export function publish(
  env: Record<string, string | undefined>,
  {
    api,
    graphql,
    git,
    remote,
    ciRoot = CI_ROOT,
  }: { api: Api; graphql: Graphql; git: Git; remote?: string; ciRoot?: string },
): string[] {
  const token = env.GH_TOKEN ?? '';
  if (!token) throw new Error(`${SECRET} is empty: the publish step got no token`);
  const app = appOf(env.APP);
  const ciSha = shaOf(env.CI_SHA, 'CI_SHA');
  const autoMergeOn = env.AUTO_MERGE !== 'false';
  const repo = `jbhirsh/${app}`;
  const url = remote ?? `https://github.com/${repo}.git`;
  const prepared = readPrepared(path.join(env.SYNC_OUT ?? '', 'prepared.json'));

  // The app's main as GitHub has it now, not the commit tokenless prepare names. Shallow and
  // blobless: the apps are hundreds of MB.
  git(['init', '-q']);
  git(['config', 'remote.origin.url', url]);
  git(['config', 'remote.origin.promisor', 'true']);
  git(['config', 'remote.origin.partialclonefilter', 'blob:none']);
  const remoteHead = (ref: string) => git(['ls-remote', url, ref], { env: tokenEnv(token) }).split(/\s/)[0];
  const base = shaOf(remoteHead('refs/heads/main'), `jbhirsh/${app}'s main`);
  git(['fetch', '-q', '--filter=blob:none', '--depth=1', 'origin', base]);
  const readApp = appReader(git, base, app);
  const { changes, settingsText } = planFor({ app, ciRoot, readApp });
  const { expected, companions } = expectedOf({ app, changes, prepared, base });

  const lines: string[] = [];
  let pull = openPull(api, repo);
  const matches = pull !== null && holdsExactly(compare(api, repo, base, pull.head.sha).files ?? [], expected);
  const action = decide({
    changes: changes.length,
    open: pull !== null,
    matches,
    mergeable: pull?.mergeable_state ?? null,
  });

  if (action === 'none') return nothingToSync({ api, repo, app, stale: Boolean(remoteHead(`refs/heads/${BRANCH}`)) });
  if (action === 'close') return closePull({ api, repo, app, ciSha, number: (pull as Pull).number });

  let head = pull?.head.sha as string;
  const fresh = action === 'build';
  if (fresh) {
    if (pull?.auto_merge) autoMergeOff(graphql, pull);
    // '' when there is no branch yet: the lease then requires there still is none.
    const oldHead = must(remoteHead(`refs/heads/${BRANCH}`));
    head = build({
      git,
      base,
      changes,
      settings: prepared.settings,
      ciSha,
      oldHead,
      remote: url,
      token,
      app,
    });
    lines.push(`${app}: pushed ${BRANCH} at ${head.slice(0, 7)}, ${changes.length} commit(s) on ${base.slice(0, 7)}.`);
  }

  try {
    pull = settlePull(
      { api, graphql, git, url, token, repo, app, ciSha, env },
      { fresh, base, head, pull, lines, changes, expected, companions, settingsText },
    );
    reportPull({ api, graphql, repo, app, autoMergeOn }, { fresh, head, pull, lines });
  } catch (error) {
    throw withDone(error, lines);
  }
  return lines;
}
