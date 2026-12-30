// The sync's git: a folder's commands, one commit per change, and a leased push.
// sync/publish.ts calls it.

import { execFileSync } from 'node:child_process';
import { SETTINGS_FILE } from '../lib/app.ts';
import { BRANCH, commitMessage } from './plan.ts';
import type { Change } from './plan.ts';
import { must } from '../lib/must.ts';

export type Git = (args: string[], options?: { input?: string | Buffer; env?: Record<string, string> }) => string;

/**
 * The secret the token comes from, as every refusal names it. A person's fine-grained token, an
 * Actions secret, with no fallback. Actions-token PRs and pushes start no workflow, so checks
 * never report.
 */
export const SECRET = 'BOT_PR_TOKEN';

/** The permissions the token needs on each app, as the refusals list them. */
export const TOKEN_NEEDS = 'Contents, Pull requests and Workflows read and write, and Checks and Commit statuses read';

/** The identity the sync's commits are made as. */
const COMMITTER = {
  GIT_AUTHOR_NAME: 'github-actions[bot]',
  GIT_AUTHOR_EMAIL: '41898282+github-actions[bot]@users.noreply.github.com',
  GIT_COMMITTER_NAME: 'github-actions[bot]',
  GIT_COMMITTER_EMAIL: '41898282+github-actions[bot]@users.noreply.github.com',
};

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
export function tokenEnv(token: string): Record<string, string> {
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

/** The modes of a plain file, the only thing the sync writes. */
export const PLAIN = new Set(['100644', '100755']);

/** Stages one change on top of `parent` and commits it: the new commit. */
function commitChange(
  {
    git,
    base,
    settings,
    ciSha,
    app,
  }: { git: Git; base: string; settings: Record<string, string>; ciSha: string; app: string },
  change: Change,
  parent: string,
): string {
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
  return git(['commit-tree', tree, '-p', parent, '-m', subject, '-m', body], { env: COMMITTER }).trim();
}

/** A refused push, said as what the token lacks where git's wording shows it. */
function pushError(error: unknown, app: string) {
  // Match git's stderr, not the error's message, whose SHAs can hold "403". stderr names the
  // pushed SHA too. So match git's own refusal wording. A refused atomic push changes nothing.
  const text = stderrOf(error);
  if (/refusing to allow .*workflow/i.test(text)) {
    return new Error(
      `${SECRET} lacks the Workflows permission on jbhirsh/${app}, which a push of a ` +
        `workflow file needs: give the token Workflows read and write there. Nothing was pushed.`,
      { cause: error },
    );
  }
  if (/\bdenied\b|returned error: 403\b|Authentication failed|could not read Username/i.test(text)) {
    return new Error(
      `${SECRET} can't push to jbhirsh/${app}: give the token ${TOKEN_NEEDS} on it. Nothing was pushed.`,
      { cause: error },
    );
  }
  return error;
}

/**
 * Builds the branch and pushes it, leased to the head read: one commit per change on `base`. git's
 * plumbing needs no work tree or app blob. Never a merge commit, which the apps' commit check
 * refuses. Returns the new head.
 */
export function build({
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
  for (const change of changes) parent = commitChange({ git, base, settings, ciSha, app }, change, parent);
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
    throw pushError(error, app);
  }
  return parent;
}

/**
 * The text of a failed command, for matching what git said.
 */
export function said(error: unknown) {
  return `${error instanceof Error ? error.message : String(error)}\n${stderrOf(error)}`;
}

/**
 * Why a command failed, in one line. gh puts GitHub's words on stderr, and the error's own message
 * only names the command.
 */
export function reasonOf(error: unknown) {
  return (stderrOf(error).trim() || said(error).trim()).split('\n')[0];
}
