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
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { ghApi, statusOf } from '../lib/comment.ts';
import { SETTINGS_FILE } from '../lib/app.ts';
import { pages } from '../lib/github.ts';
import { problems as templateProblems } from '../pr-template/structure.ts';
import { addCompanions, formatSettings, settingsProblems } from './companion.ts';
import { APPS, CI_ROOT, loadManifest, resolve } from './manifest.ts';
import {
  BRANCH,
  blobSha,
  MARKER,
  blockers,
  changesFor,
  CI_REPO,
  commitMessage,
  decide,
  expectedPinFinding,
  PR_TITLE,
  prBody,
  report,
} from './plan.ts';
import type { Companion, Resolved } from './manifest.ts';
import type { Change, Thread } from './plan.ts';
import type { Api } from '../lib/comment.ts';
import { isMain } from '../lib/entry.ts';
import { must } from '../lib/must.ts';

export type Graphql = (query: string, variables: Record<string, unknown>) => unknown;
export type Git = (args: string[], options?: { input?: string | Buffer; env?: Record<string, string> }) => string;

/**
 * The secret the token comes from, as every refusal names it. A person's fine-grained token, an
 * Actions secret, with no fallback. Actions-token PRs and pushes start no workflow, so checks
 * never report.
 */
export const SECRET = 'BOT_PR_TOKEN';
/** The PR template, whose shape is checked before it is synced. */
const TEMPLATE = '.github/pull_request_template.md';
/** The permissions the token needs on each app, as the refusals list them. */
const TOKEN_NEEDS = 'Contents, Pull requests and Workflows read and write, and Checks and Commit statuses read';
/** The identity the sync's commits are made as. */
const COMMITTER = {
  GIT_AUTHOR_NAME: 'github-actions[bot]',
  GIT_AUTHOR_EMAIL: '41898282+github-actions[bot]@users.noreply.github.com',
  GIT_COMMITTER_NAME: 'github-actions[bot]',
  GIT_COMMITTER_EMAIL: '41898282+github-actions[bot]@users.noreply.github.com',
};

/**
 * The app a run is for, checked: one of the manifest's apps.
 */
export function appOf(value: string | undefined) {
  if (!value || !APPS.includes(value)) {
    throw new Error(`the app must be one of ${APPS.join(', ')}, not "${value ?? ''}"`);
  }
  return value;
}

/**
 * A commit SHA from the environment, checked.
 */
function shaOf(value: string | undefined, name: string) {
  if (!value || !/^[0-9a-f]{40}$/.test(value)) throw new Error(`${name} must be a full commit SHA`);
  return value;
}

/**
 * What is wrong with the files the sync would write, checked first: the template's shape. This
 * repo's CI must have linted the workflows (sync/content.test.ts). The sync imports no package, so
 * its jobs install none.
 */
export function contentProblems(files: Resolved[], ciRoot: string): string[] {
  return files
    .filter((file) => file.path === TEMPLATE)
    .flatMap((file) =>
      templateProblems(readFileSync(path.join(ciRoot, file.source), 'utf8')).map((p) => `${file.source}: ${p}`),
    );
}

/**
 * An app's settings, from its ci.json's text ('' when it has none).
 */
function settingsOf(text: string): Record<string, unknown> {
  if (text.trim() === '') return {};
  const value: unknown = JSON.parse(text);
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new Error(`${SETTINGS_FILE} must hold an object`);
  }
  return value as Record<string, unknown>;
}

/**
 * What the sync would change in an app, read through `readApp`, refusing
 * content that fails its checks.
 */
export function planFor({
  app,
  ciRoot,
  readApp,
}: {
  app: string;
  ciRoot: string;
  readApp: (file: string) => Buffer | null;
}) {
  const files = resolve(loadManifest(ciRoot), app);
  const found = contentProblems(files, ciRoot);
  if (found.length > 0) {
    throw new Error(`refusing to sync files that fail their checks:\n  - ${found.join('\n  - ')}`);
  }
  const settingsText = readApp(SETTINGS_FILE)?.toString('utf8') ?? '';
  const changes = changesFor(
    files,
    (source) => readFileSync(path.join(ciRoot, source)),
    readApp,
    settingsOf(settingsText),
    (loadManifest(ciRoot).retired ?? []).filter((entry) => entry.apps.includes(app)),
  );
  return { changes, settingsText };
}

/**
 * The app's ci.json after each change that adds companions, by the change's
 * path, the companions accumulating in commit order.
 */
export async function settingsAfter(
  changes: Change[],
  settingsText: string,
  format: (text: string) => Promise<string> | string,
): Promise<Record<string, string>> {
  const out: Record<string, string> = {};
  let text = settingsText;
  for (const change of changes) {
    if (change.companions.length === 0) continue;
    text = await format(addCompanions(text, change.companions));
    out[change.path] = text;
  }
  return out;
}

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

// -------------------------------------------------------------- prepare

/**
 * A reader of an app's checkout on disk. It refuses a file that isn't UTF-8 text, which publish
 * would read lossily.
 */
function diskReader(root: string, app: string): (file: string) => Buffer | null {
  return (file) => {
    let bytes: Buffer;
    try {
      bytes = readFileSync(path.join(root, file));
    } catch {
      return null;
    }
    if (!Buffer.from(bytes.toString('utf8'), 'utf8').equals(bytes)) throw notText(file, app);
    return bytes;
  };
}

/**
 * The tokenless step, the only one running app code. For companions, it installs the app's Prettier
 * without install scripts. It writes prepared.json, publish's artifact.
 *
 * @param env APP, APP_ROOT, SYNC_OUT
 * @param deps tests' `ciRoot` and `git`
 * @returns what to print
 */
export async function prepare(
  env: Record<string, string | undefined>,
  {
    install,
    format = formatSettings,
    ciRoot = CI_ROOT,
    git = gitIn,
  }: {
    install: (root: string) => void;
    format?: (text: string, root: string) => Promise<string>;
    ciRoot?: string;
    git?: (cwd: string) => Git;
  },
): Promise<string[]> {
  const app = appOf(env.APP);
  const root = path.resolve(env.APP_ROOT ?? '.');
  const out = env.SYNC_OUT;
  if (!out) throw new Error('SYNC_OUT names no folder');
  const readApp = diskReader(root, app);
  const { changes, settingsText } = planFor({
    app,
    ciRoot,
    readApp,
  });
  const appSha = git(root)(['rev-parse', 'HEAD']).trim();
  const needs = changes.some((change) => change.companions.length > 0);
  if (needs) install(root);
  const settings = await settingsAfter(changes, settingsText, (text) => format(text, root));
  mkdirSync(out, { recursive: true });
  writeFileSync(path.join(out, 'prepared.json'), JSON.stringify({ appSha, settings }));
  return report(app, changes, env.CI_SHA ?? 'HEAD');
}

// -------------------------------------------------------------- publish

/**
 * What prepare left, checked where it enters the step with the token. It is data: only its ci.json
 * texts are used, each guarded, while its commit is main's head.
 */
export function readPrepared(file: string): { appSha: string; settings: Record<string, string> } {
  let text: string;
  try {
    text = readFileSync(file, 'utf8');
  } catch {
    throw new Error(`${file} is missing: the Prepare job for this app failed or was skipped, so its log says why.`);
  }
  const value: unknown = JSON.parse(text);
  const v = value as { appSha?: unknown; settings?: unknown };
  if (typeof value !== 'object' || value === null || typeof v.appSha !== 'string') {
    throw new Error(`${file} is not what prepare writes`);
  }
  const settings = v.settings;
  if (
    typeof settings !== 'object' ||
    settings === null ||
    Array.isArray(settings) ||
    !Object.values(settings as Record<string, unknown>).every((text) => typeof text === 'string')
  ) {
    throw new Error(`${file}: settings must map paths to text`);
  }
  return {
    appSha: shaOf(v.appSha, 'prepared.json appSha'),
    settings: settings as Record<string, string>,
  };
}

/** A pull request, as far as the sync reads it. */
export type Pull = {
  number: number;
  node_id: string;
  draft: boolean;
  mergeable_state: string | null;
  auto_merge: unknown;
  head: { sha: string };
};

/**
 * The app's open sync PR into main, or null, known by the sync's marker. Anyone can push that
 * branch name. So an open PR without the marker is a person's: refuse it.
 */
function openPull(api: Api, repo: string): Pull | null {
  const [owner] = repo.split('/');
  const list = (
    api('GET', `repos/${repo}/pulls?head=${owner}:${BRANCH}&base=main&state=open&per_page=100`) as {
      number: number;
      body: string | null;
      head: { repo: { full_name: string } | null };
    }[]
  ).filter((pull) => pull.head.repo?.full_name === repo);
  if (list.length === 0) return null;
  const ours = list.find((pull) => pull.body?.includes(MARKER));
  if (!ours) {
    throw new Error(
      `${repo}#${must(list[0]).number} comes from ${BRANCH} but the sync didn't open it (its description lacks ` +
        `${MARKER}): close it, or move its work to another branch, and the next run opens its own.`,
    );
  }
  return api('GET', `repos/${repo}/pulls/${ours.number}`) as Pull;
}

/** A file of a compare, as GitHub lists it. */
export type ComparedFile = {
  filename: string;
  status: string;
  sha: string | null;
  previous_filename?: string;
};

/** A three-dot compare, as far as the sync reads it. */
export type Comparison = {
  ahead_by: number;
  behind_by: number;
  merge_base_commit: { sha: string };
  files?: ComparedFile[];
};

/**
 * The files a branch changes since it left `base` (GitHub's three-dot
 * compare), with their blobs.
 */
function compare(api: Api, repo: string, base: string, head: string): Comparison {
  return api('GET', `repos/${repo}/compare/${base}...${head}`) as Comparison;
}

/** What the branch must leave at each path it changes: these bytes, or nothing (`null`). */
export type Expected = Map<string, Buffer | null>;

/**
 * Whether a branch changes exactly these files, to exactly these bytes.
 */
function holdsExactly(files: { filename: string; status: string; sha: string | null }[], expected: Expected) {
  return (
    files.length === expected.size &&
    files.every((file) => {
      const want = expected.get(file.filename);
      if (want === null) return file.status === 'removed';
      return want !== undefined && ['added', 'modified'].includes(file.status) && file.sha === blobSha(want);
    })
  );
}

/**
 * The mode GitHub holds for a path at a commit, or null when it holds none.
 */
function modeAt(api: Api, repo: string, commit: string, file: string) {
  let tree = (api('GET', `repos/${repo}/git/commits/${commit}`) as { tree: { sha: string } }).tree.sha;
  const segments = file.split('/');
  for (const [i, segment] of segments.entries()) {
    const { tree: entries } = api('GET', `repos/${repo}/git/trees/${tree}`) as {
      tree: { path: string; mode: string; type: string; sha: string }[];
    };
    const entry = entries.find((e) => e.path === segment);
    if (!entry) return null;
    if (i === segments.length - 1) return entry.mode;
    if (entry.type !== 'tree') return null;
    tree = entry.sha;
  }
  return null;
}

/**
 * The guard: what GitHub holds on the pushed branch is only what the sync
 * meant to write. Returns each problem; [] when there is none.
 */
export function guard({
  api,
  repo,
  base,
  head,
  commits,
  expected,
  settingsBefore,
  companions,
}: {
  api: Api;
  repo: string;
  base: string;
  head: string;
  commits: number;
  expected: Expected;
  settingsBefore: string;
  companions: Companion[];
}): string[] {
  const { ahead_by: ahead, behind_by: behind, files = [] } = compare(api, repo, base, head);
  const problems: string[] = [];
  if (ahead !== commits || behind !== 0) {
    problems.push(`the branch is ${ahead} commit(s) ahead and ${behind} behind its base, not ${commits} and 0`);
  }
  const seen = new Set(files.map((file) => file.filename));
  for (const file of files) {
    const want = expected.get(file.filename);
    if (want === undefined) {
      problems.push(`${file.filename} is not a file the sync writes`);
      continue;
    }
    if (want === null) {
      if (file.status !== 'removed') problems.push(`${file.filename} is ${file.status}, not removed`);
      continue;
    }
    if (!['added', 'modified'].includes(file.status) || file.previous_filename) {
      problems.push(`${file.filename} is ${file.status}: only an added or modified file is synced`);
    }
    if (file.sha !== blobSha(want)) problems.push(`${file.filename} is not byte-identical to its source`);
    const now = modeAt(api, repo, head, file.filename);
    // An added file is not at the base: its mode there is null.
    const before = modeAt(api, repo, base, file.filename);
    if (now !== (before ?? '100644') || !PLAIN.has(String(now))) {
      problems.push(`${file.filename} has mode ${now}, not ${before ?? '100644'} (a plain file)`);
    }
  }
  for (const file of expected.keys()) {
    if (!seen.has(file)) problems.push(`${file} is missing from the branch`);
  }
  if (expected.has(SETTINGS_FILE)) {
    problems.push(
      ...settingsProblems(settingsBefore, (expected.get(SETTINGS_FILE) as Buffer).toString('utf8'), companions),
    );
  }
  return problems;
}

/**
 * git in a folder, its output as text. The environment's `GIT_*` is left out, so no hook or caller
 * setting reaches it. `GIT_ALLOW_PROTOCOL` stays: the tests set it to keep git off the network
 * (vitest.config.ts).
 */
export function gitIn(cwd: string): Git {
  const base = Object.fromEntries(
    Object.entries(process.env).filter(([key]) => !key.startsWith('GIT_') || key === 'GIT_ALLOW_PROTOCOL'),
  );
  return (args, { input, env = {} } = {}) =>
    execFileSync('git', ['-c', 'core.hooksPath=/dev/null', ...args], {
      cwd,
      input,
      encoding: 'utf8',
      stdio: ['pipe', 'pipe', 'pipe'],
      env: { ...base, GIT_TERMINAL_PROMPT: '0', ...env },
      maxBuffer: 64 * 1024 * 1024,
      timeout: 300_000,
    });
}

/**
 * The environment that hands git the token for github.com, as actions/checkout does. Only this
 * process's children get it, and nothing goes on disk.
 */
function tokenEnv(token: string): Record<string, string> {
  return {
    GIT_CONFIG_COUNT: '1',
    GIT_CONFIG_KEY_0: 'http.https://github.com/.extraheader',
    GIT_CONFIG_VALUE_0: `AUTHORIZATION: basic ${Buffer.from(`x-access-token:${token}`).toString('base64')}`,
  };
}

/** What a failed command printed to stderr, or '' when it printed nothing. */
function stderrOf(error: unknown) {
  return String((error as { stderr?: string | Buffer } | null)?.stderr ?? '');
}

/**
 * The text of a failed command, for matching what git said.
 */
function said(error: unknown) {
  return `${error instanceof Error ? error.message : String(error)}\n${stderrOf(error)}`;
}

/**
 * Why a command failed, in one line. gh puts GitHub's words on stderr, and the error's own message
 * only names the command.
 */
function reasonOf(error: unknown) {
  return (stderrOf(error).trim() || said(error).trim()).split('\n')[0];
}

/**
 * GitHub refuses auto-merge when a PR could merge now: clean, has_hooks, or unstable (an optional
 * check failed). gh's `pr merge --auto` merges those at once (its isImmediatelyMergeable).
 */
const MERGEABLE_NOW = /\bis in (clean|unstable|has_hooks) status\b/i;

/**
 * Turns auto-merge on, rebasing (BoardGames refuses a squash), bound to the verified head. With
 * nothing to wait for, merges at once. Any other refusal fails with GitHub's reason.
 */
function autoMerge({
  api,
  graphql,
  repo,
  pull,
  head,
}: {
  api: Api;
  graphql: Graphql;
  repo: string;
  pull: Pull;
  head: string;
}) {
  try {
    graphql(
      `
        mutation ($id: ID!, $head: GitObjectID!) {
          enablePullRequestAutoMerge(input: { pullRequestId: $id, mergeMethod: REBASE, expectedHeadOid: $head }) {
            clientMutationId
          }
        }
      `,
      { id: pull.node_id, head },
    );
    return `auto-merge is on for ${head.slice(0, 7)}`;
  } catch (error) {
    const text = said(error).trim();
    if (!MERGEABLE_NOW.test(text)) {
      throw new Error(
        `GitHub refused to turn auto-merge on for ${repo}#${pull.number} (${reasonOf(error)}): ` +
          'merge it by hand once its checks pass, or dispatch the sync again.',
        { cause: error },
      );
    }
    api('PUT', `repos/${repo}/pulls/${pull.number}/merge`, { sha: head, merge_method: 'rebase' });
    return `nothing to wait for, so merged ${head.slice(0, 7)}`;
  }
}

/**
 * Turns the PR's auto-merge off: before a push, on a guard refusal, or when this run may not enable
 * it.
 */
function autoMergeOff(graphql: Graphql, pull: Pull) {
  graphql(
    `
      mutation ($id: ID!) {
        disablePullRequestAutoMerge(input: { pullRequestId: $id }) {
          clientMutationId
        }
      }
    `,
    { id: pull.node_id },
  );
}

/**
 * The PR's review threads.
 */
function threadsOf(graphql: Graphql, repo: string, number: number): Thread[] {
  const [owner, name] = repo.split('/');
  const data = graphql(
    `
      query ($owner: String!, $name: String!, $number: Int!) {
        repository(owner: $owner, name: $name) {
          pullRequest(number: $number) {
            reviewThreads(first: 100) {
              nodes {
                id
                isResolved
                path
                line
                comments(first: 1) {
                  nodes {
                    url
                    body
                    author {
                      login
                    }
                  }
                }
              }
            }
          }
        }
      }
    `,
    { owner, name, number },
  );
  type ThreadNode = {
    id?: string;
    isResolved: boolean;
    path: string | null;
    line: number | null;
    comments?: { nodes?: { url: string; body?: string; author?: { login: string } | null }[] };
  };
  const answer = data as {
    repository?: { pullRequest?: { reviewThreads?: { nodes?: ThreadNode[] } } };
  } | null;
  return (answer?.repository?.pullRequest?.reviewThreads?.nodes ?? []).map((n) => ({
    id: n.id,
    isResolved: n.isResolved,
    path: n.path,
    line: n.line,
    url: n.comments?.nodes?.[0]?.url,
    author: n.comments?.nodes?.[0]?.author?.login,
    body: n.comments?.nodes?.[0]?.body,
  }));
}

/**
 * Answers and resolves CodeQL's expected "Unpinned tag" threads (plan.ts's `expectedPinFinding`).
 * Callers use `@main` by the owner's decision. Open threads block a merge, and nobody reads a bot's
 * PR.
 *
 * Returns the threads still to count.
 */
function answerExpected(graphql: Graphql, threads: Thread[]): { threads: Thread[]; said: string[] } {
  const said: string[] = [];
  for (const thread of threads) {
    if (!expectedPinFinding(thread)) continue;
    graphql(
      `
        mutation ($id: ID!, $body: String!) {
          addPullRequestReviewThreadReply(input: { pullRequestReviewThreadId: $id, body: $body }) {
            clientMutationId
          }
        }
      `,
      {
        id: thread.id,
        body: 'Expected: this workflow is synced from jbhirsh/ci, whose callers use `@main` on purpose (the apps run ci with no version pin).\n\n---\n_Generated by [Claude Code](https://claude.ai/code)_',
      },
    );
    graphql(
      `
        mutation ($id: ID!) {
          resolveReviewThread(input: { threadId: $id }) {
            clientMutationId
          }
        }
      `,
      { id: thread.id },
    );
    said.push(thread.path ?? 'a workflow');
  }
  return { threads: threads.filter((t) => !expectedPinFinding(t)), said };
}

/**
 * The app's rules on main: required status checks and every rule's type. The types name the cause
 * when a blocked PR shows nothing else.
 */
function rulesOf(api: Api, repo: string): { required: string[]; types: string[] } {
  const rules = pages(api, `repos/${repo}/rules/branches/main`) as {
    type: string;
    parameters?: { required_status_checks?: { context: string }[] };
  }[];
  return {
    required: rules
      .filter((rule) => rule.type === 'required_status_checks')
      .flatMap((rule) => rule.parameters?.required_status_checks ?? [])
      .map((check) => check.context),
    types: [...new Set(rules.map((rule) => rule.type))],
  };
}

/** The modes of a plain file, the only thing the sync writes. */
const PLAIN = new Set(['100644', '100755']);

/**
 * Builds the branch and pushes it, leased to the head read: one commit per change on `base`. git's
 * plumbing needs no work tree or app blob. Never a merge commit, which the apps' commit check
 * refuses. Returns the new head.
 */
function build({
  git,
  base,
  changes,
  settings,
  ciSha,
  oldHead,
  remote,
  token,
  app,
}: {
  git: Git;
  base: string;
  changes: Change[];
  settings: Record<string, string>;
  ciSha: string;
  oldHead: string;
  remote: string;
  token: string;
  app: string;
}) {
  git(['read-tree', base]);
  let parent = base;
  for (const change of changes) {
    if (change.status === 'removed') git(['update-index', '--force-remove', change.path]);
    const files: [string, Buffer][] = change.status === 'removed' ? [] : [[change.path, change.bytes]];
    if (settings[change.path] !== undefined) {
      files.push([SETTINGS_FILE, Buffer.from(must(settings[change.path]))]);
    }
    for (const [file, bytes] of files) {
      const blob = git(['hash-object', '-w', '--stdin'], { input: bytes }).trim();
      const mode = git(['ls-tree', base, '--', file]).split(' ')[0] || '100644';
      // A link (120000) would keep the text as its target; a submodule
      // (160000) can't hold it at all.
      if (!PLAIN.has(mode)) {
        throw new Error(
          `${file} in jbhirsh/${app} is not a plain file (mode ${mode}): the sync writes only ` +
            'plain files, so replace it with one in the app. Nothing was pushed.',
        );
      }
      git(['update-index', '--add', '--cacheinfo', `${mode},${blob},${file}`]);
    }
    // --missing-ok: without it git first fetches every blob the index names. That is the whole app
    // (hundreds of MB), just to check they exist.
    const tree = git(['write-tree', '--missing-ok']).trim();
    const { subject, body } = commitMessage(change, ciSha);
    parent = git(['commit-tree', tree, '-p', parent, '-m', subject, '-m', body], {
      env: COMMITTER,
    }).trim();
  }
  try {
    // push.negotiate: once main moves past `base`, GitHub stops advertising it. Without
    // negotiating, git then fetches all of base's blobs: the whole app again.
    git(
      [
        '-c',
        'push.negotiate=true',
        'push',
        '--atomic',
        `--force-with-lease=refs/heads/${BRANCH}:${oldHead}`,
        remote,
        `${parent}:refs/heads/${BRANCH}`,
      ],
      { env: tokenEnv(token) },
    );
  } catch (error) {
    // Match git's stderr, not the error's message, whose SHAs can hold "403". stderr names the
    // pushed SHA too. So match git's own refusal wording. A refused atomic push changes nothing.
    const text = stderrOf(error);
    if (/refusing to allow .*workflow/i.test(text)) {
      throw new Error(
        `${SECRET} lacks the Workflows permission on jbhirsh/${app}, which a push of a ` +
          `workflow file needs: give the token Workflows read and write there. Nothing was pushed.`,
        { cause: error },
      );
    }
    if (/\bdenied\b|returned error: 403\b|Authentication failed|could not read Username/i.test(text)) {
      throw new Error(
        `${SECRET} can't push to jbhirsh/${app}: give the token ${TOKEN_NEEDS} on it. Nothing was pushed.`,
        { cause: error },
      );
    }
    throw error;
  }
  return parent;
}

/** An error that also carries what the run had done, so main's log says it first. */
function withDone(error: unknown, done: string[]) {
  const out = error instanceof Error ? error : new Error(String(error));
  (out as Error & { done?: string[] }).done = done;
  return out;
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
  // Every synced file is text, read as UTF-8. One with a replacement character is refused, as
  // prepare does, not compared lossily.
  const readApp: (file: string) => Buffer | null = (file) => {
    let text: string;
    try {
      text = git(['cat-file', 'blob', `${base}:${file}`]);
    } catch {
      return null;
    }
    if (text.includes('\uFFFD')) throw notText(file, app);
    return Buffer.from(text, 'utf8');
  };
  const { changes, settingsText } = planFor({ app, ciRoot, readApp });

  // What the branch must change, and to what.
  const expected: Expected = new Map(
    changes.map((change) => [change.path, change.status === 'removed' ? null : change.bytes]),
  );
  const companions = changes.flatMap((change) => change.companions);
  const withSettings = changes.filter((change) => change.companions.length > 0);
  if (withSettings.length > 0 && prepared.appSha !== base) {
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
  if (withSettings.length > 0) {
    expected.set(SETTINGS_FILE, Buffer.from(must(prepared.settings[(withSettings.at(-1) as Change).path])));
  }

  const lines: string[] = [];
  let pull = openPull(api, repo);
  const matches = pull !== null && holdsExactly(compare(api, repo, base, pull.head.sha).files ?? [], expected);
  const action = decide({
    changes: changes.length,
    open: pull !== null,
    matches,
    mergeable: pull?.mergeable_state ?? null,
  });

  if (action === 'none') {
    // A closed PR or a run failing after its push left this branch. With nothing to sync, nobody
    // needs it.
    if (remoteHead(`refs/heads/${BRANCH}`)) {
      deleteBranch(api, repo);
      return [`${app}: every synced file matches ${CI_REPO}; deleted a stale ${BRANCH}.`];
    }
    return [`${app}: every synced file matches ${CI_REPO}; no PR open.`];
  }
  if (action === 'close') {
    const number = (pull as Pull).number;
    api('POST', `repos/${repo}/issues/${number}/comments`, {
      body: `Every synced file in this repo matches [${CI_REPO}@${ciSha.slice(0, 7)}](https://github.com/${CI_REPO}/commit/${ciSha}) again, so this PR has nothing left to sync.`,
    });
    api('PATCH', `repos/${repo}/pulls/${number}`, { state: 'closed' });
    deleteBranch(api, repo);
    return [`${app}: closed #${number}: every synced file matches ${CI_REPO} again.`];
  }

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
    const current = pull as Pull;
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
  } catch (error) {
    throw withDone(error, lines);
  }
  return lines;
}

/**
 * Why a synced file of the app can't be compared: it isn't UTF-8 text.
 */
function notText(file: string, app: string) {
  return new Error(
    `${file} in jbhirsh/${app} is not UTF-8 text: the sync holds only text files, so replace it in the app.`,
  );
}

/**
 * Deletes the sync's branch; one already gone is what this wanted.
 */
function deleteBranch(api: Api, repo: string) {
  try {
    api('DELETE', `repos/${repo}/git/refs/heads/${BRANCH}`);
  } catch (error) {
    if (![404, 422].includes(statusOf(error) ?? 0)) throw error;
  }
}

/**
 * Opens the sync PR for the pushed branch. A token may push but not open PRs, and GitHub can't be
 * asked. On refusal, the branch is deleted and the permission named.
 *
 * @param api
 * @param repo
 * @param body
 * @param unpush leased to the head
 */
function openNew(api: Api, repo: string, body: string, unpush: () => void): number {
  try {
    return (
      api('POST', `repos/${repo}/pulls`, { title: PR_TITLE, head: BRANCH, base: 'main', body }) as {
        number: number;
      }
    ).number;
  } catch (error) {
    unpush();
    throw new Error(
      `GitHub refused to open the sync PR in ${repo} (${reasonOf(error)}): ` +
        `${SECRET} needs Pull requests read and write there. The pushed ${BRANCH} was deleted again.`,
      { cause: error },
    );
  }
}

/**
 * The app's ci.json at a commit, by the contents API ('' when it has none).
 */
function readSettingsAt(api: Api, repo: string, ref: string) {
  try {
    const file = api('GET', `repos/${repo}/contents/${SETTINGS_FILE}?ref=${ref}`) as {
      content: string;
    };
    return Buffer.from(file.content, 'base64').toString('utf8');
  } catch (error) {
    if (statusOf(error) === 404) return '';
    throw error;
  }
}

// ------------------------------------------------------------------ CLI

/**
 * GitHub's GraphQL API through gh (GH_TOKEN from the environment).
 */
export function ghGraphql(query: string, variables: Record<string, unknown>): unknown {
  const out = execFileSync('gh', ['api', 'graphql', '--input', '-'], {
    input: JSON.stringify({ query, variables }),
    encoding: 'utf8',
    stdio: ['pipe', 'pipe', 'pipe'],
    timeout: 30_000,
  });
  const parsed = JSON.parse(out) as { data?: unknown; errors?: { message: string }[] };
  if (parsed.errors?.length) throw new Error(parsed.errors.map((e) => e.message).join('; '));
  return parsed.data;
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
  try {
    if (command === 'check') {
      const { go, message } = check(env, api, deps.checkedOut);
      log(message);
      if (env.GITHUB_OUTPUT) writeFileSync(env.GITHUB_OUTPUT, `go=${go}\n`, { flag: 'a' });
      return 0;
    }
    if (command === 'prepare') {
      for (const line of await prepare(env, { install, ciRoot, git: gitFor })) log(line);
      return 0;
    }
    if (command === 'publish') {
      const work = path.join(env.RUNNER_TEMP ?? env.SYNC_OUT ?? '.', 'sync-files-git');
      mkdirSync(work, { recursive: true });
      for (const line of publish(env, { api, graphql, git: gitFor(work), remote, ciRoot })) {
        log(line);
      }
      return 0;
    }
    if (command === 'dry-run' && rest.length === 2) {
      for (const line of dryRun(must(rest[0]), path.resolve(must(rest[1])), ciRoot)) log(line);
      return 0;
    }
    log('usage: node sync/sync.ts check | prepare | publish | dry-run <app> <app dir>');
    return 2;
  } catch (error) {
    for (const line of (error as { done?: string[] } | null)?.done ?? []) log(line);
    const message = error instanceof Error ? error.message : String(error);
    for (const line of message.split('\n')) log(`::error::${line}`);
    return 1;
  }
}

/* c8 ignore next 3: the command line itself, run by the action */
if (isMain(import.meta.url)) {
  process.exitCode = await main(process.argv.slice(2), process.env);
}
