// The sync (ci#109) keeps each app's copies of sync/manifest.json's files byte-identical to source.
// Each app gets one PR from `bot/sync-files`, which merges once required checks pass.
// The workflow .github/workflows/sync-files.yml runs it after main's CI, or by hand.
//
//     node sync/sync.ts check | prepare | publish
//     node sync/sync.ts dry-run <app> <app dir>
//
// By decision, closing a sync PR doesn't stop the sync: the next drift opens another. To hold it,
// draft it or dispatch with auto-merge off.
import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { ghApi } from '../lib/comment.ts';
import { APPS, CI_ROOT } from './manifest.ts';
import { CI_REPO, prBody, report } from './plan.ts';
import type { Api } from '../lib/comment.ts';
import { isMain } from '../lib/entry.ts';
import { must } from '../lib/must.ts';
import { SECRET, TOKEN_NEEDS, gitIn } from './git.ts';
import type { Git } from './git.ts';
import { ghGraphql } from './merge.ts';
import type { Graphql } from './merge.ts';
import { appOf, shaOf, planFor, diskReader, prepare } from './prepare.ts';
import { publish } from './publish.ts';

// ---------------------------------------------------------------- check

/**
 * Both jobs' first step, before any app is touched. It refuses an empty token or a ci commit
 * whose CI didn't pass. It skips non-head commits.
 *
 * @param env TOKEN_SET, CI_SHA, GH_TOKEN (Actions, with actions read)
 * @param api
 * @param checkedOut must equal CI_SHA
 */
export function check(
  env: Record<string, string | undefined>,
  api: Api,
  checkedOut: () => string = () => gitIn(CI_ROOT)(['rev-parse', 'HEAD']).trim(),
): { go: boolean; message: string } {
  if (env.TOKEN_SET !== 'true') {
    throw new Error(
      `${SECRET} is empty: add it as an Actions secret of ${CI_REPO}, a fine-grained token on ` +
        `${APPS.map((app) => `jbhirsh/${app}`).join(', ')} with ${TOKEN_NEEDS}. ` +
        'Nothing was changed in any app.',
    );
  }
  const sha = shaOf(env.CI_SHA, 'CI_SHA');
  const head = (api('GET', `repos/${CI_REPO}/commits/main`) as { sha: string }).sha;
  const here = checkedOut();
  if (head !== sha || here !== sha) {
    return {
      go: false,
      message:
        `${CI_REPO}@${sha.slice(0, 7)} is not main's head (${head.slice(0, 7)}; this checkout of main: ` +
        `${here.slice(0, 7)}), so nothing is synced: ` +
        "a run from main's head syncs, after its CI passes or when dispatched on main.",
    };
  }
  const runs = api(
    'GET',
    `repos/${CI_REPO}/actions/workflows/ci.yml/runs?head_sha=${sha}&branch=main&event=push&status=success&per_page=1`,
  ) as { total_count: number } | null;
  if (!runs || runs.total_count < 1) {
    throw new Error(
      `CI hasn't passed on ${CI_REPO}@${sha.slice(0, 7)} (its push to main): the sync runs only from ` +
        'a commit whose Check and Against jobs passed. Dispatch it again once they have.',
    );
  }
  return { go: true, message: `Syncing from ${CI_REPO}@${sha.slice(0, 7)}, whose CI passed.` };
}

/**
 * The dry run: the PR the sync would open for an app's checkout.
 */
export function dryRun(app: string, root: string, ciRoot: string = CI_ROOT): string[] {
  const readApp = diskReader(root, app);
  const { changes } = planFor({
    app: appOf(app),
    ciRoot,
    readApp,
  });
  let ciSha = 'HEAD';
  try {
    ciSha = gitIn(ciRoot)(['rev-parse', 'HEAD']).trim();
  } catch {
    // Not a git checkout: the report names no commit.
  }
  const lines = report(app, changes, ciSha);
  if (changes.length > 0) lines.push('', prBody({ ciSha, changes }));
  return lines;
}

/**
 * Installs the app's packages, with no install scripts, for its Prettier.
 */
function npmCi(root: string) {
  execFileSync('npm', ['ci', '--ignore-scripts', '--no-audit', '--no-fund'], {
    cwd: root,
    stdio: 'inherit',
  });
}

type Command = {
  env: Record<string, string | undefined>;
  log: (line: string) => void;
  api: Api;
  graphql: Graphql;
  gitFor: (cwd: string) => Git;
  remote: string | undefined;
  ciRoot: string;
};

function runCheck({ env, log, api }: Command, checkedOut: (() => string) | undefined): number {
  const { go, message } = check(env, api, checkedOut);
  log(message);
  if (env.GITHUB_OUTPUT) writeFileSync(env.GITHUB_OUTPUT, `go=${go}\n`, { flag: 'a' });
  return 0;
}

function runPublish({ env, log, api, graphql, gitFor, remote, ciRoot }: Command): number {
  const work = path.join(env.RUNNER_TEMP ?? env.SYNC_OUT ?? '.', 'sync-files-git');
  mkdirSync(work, { recursive: true });
  for (const line of publish(env, { api, graphql, git: gitFor(work), remote, ciRoot })) {
    log(line);
  }
  return 0;
}

/**
 * The command line; returns its exit code.
 *
 * @param argv
 * @param env
 * @param log
 * @param deps GitHub, git and npm, unless a test brings its own
 */
export async function main(
  argv: string[],
  env: Record<string, string | undefined>,
  log: (line: string) => void = console.log,
  deps: {
    api?: Api;
    graphql?: Graphql;
    gitFor?: (cwd: string) => Git;
    install?: (root: string) => void;
    remote?: string;
    ciRoot?: string;
    checkedOut?: () => string;
  } = {},
) {
  const { api = ghApi, graphql = ghGraphql, gitFor = gitIn, install = npmCi } = deps;
  const { remote, ciRoot = CI_ROOT } = deps;
  const [command, ...rest] = argv;
  const say = (lines: string[]) => lines.forEach((line) => log(line));
  try {
    const run = { env, log, api, graphql, gitFor, install, remote, ciRoot };
    if (command === 'check') return runCheck(run, deps.checkedOut);
    if (command === 'prepare') {
      say(await prepare(env, { install, ciRoot, git: gitFor }));
      return 0;
    }
    if (command === 'publish') return runPublish(run);
    if (command === 'dry-run' && rest.length === 2) {
      say(dryRun(must(rest[0]), path.resolve(must(rest[1])), ciRoot));
      return 0;
    }
    log('usage: node sync/sync.ts check | prepare | publish | dry-run <app> <app dir>');
    return 2;
  } catch (error) {
    say((error as { done?: string[] } | null)?.done ?? []);
    const message = error instanceof Error ? error.message : String(error);
    for (const line of message.split('\n')) log(`::error::${line}`);
    return 1;
  }
}

/* c8 ignore next 3: the command line itself, run by the action */
if (isMain(import.meta.url)) {
  process.exitCode = await main(process.argv.slice(2), process.env);
}
