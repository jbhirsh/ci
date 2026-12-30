// What the sync reads and writes on GitHub. That is the app's open sync PR, its branch
// and rules, and the guard over what was pushed.

import { statusOf } from '../lib/comment.ts';
import { SETTINGS_FILE } from '../lib/app.ts';
import { pages } from '../lib/github.ts';
import { settingsProblems } from './companion.ts';
import { BRANCH, blobSha, MARKER, PR_TITLE } from './plan.ts';
import type { Companion } from './manifest.ts';
import type { Api } from '../lib/comment.ts';
import { must } from '../lib/must.ts';
import { SECRET, PLAIN, reasonOf } from './git.ts';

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
export function openPull(api: Api, repo: string): Pull | null {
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
type ComparedFile = {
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
export function compare(api: Api, repo: string, base: string, head: string): Comparison {
  return api('GET', `repos/${repo}/compare/${base}...${head}`) as Comparison;
}

/** What the branch must leave at each path it changes: these bytes, or nothing (`null`). */
export type Expected = Map<string, Buffer | null>;

/**
 * Whether a branch changes exactly these files, to exactly these bytes.
 */
export function holdsExactly(files: { filename: string; status: string; sha: string | null }[], expected: Expected) {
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

/** Why one file on the pushed branch isn't what the sync writes there, or []. */
function fileMatches(
  file: ComparedFile,
  want: Buffer | null | undefined,
  { api, repo, base, head }: { api: Api; repo: string; base: string; head: string },
): string[] {
  if (want === undefined) return [`${file.filename} is not a file the sync writes`];
  if (want === null) return file.status === 'removed' ? [] : [`${file.filename} is ${file.status}, not removed`];
  const problems: string[] = [];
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
  return problems;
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
    problems.push(...fileMatches(file, expected.get(file.filename), { api, repo, base, head }));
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
 * The app's rules on main: required status checks and every rule's type. The types name the cause
 * when a blocked PR shows nothing else.
 */
export function rulesOf(api: Api, repo: string): { required: string[]; types: string[] } {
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

/**
 * Deletes the sync's branch; one already gone is what this wanted.
 */
export function deleteBranch(api: Api, repo: string) {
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
export function openNew(api: Api, repo: string, body: string, unpush: () => void): number {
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
export function readSettingsAt(api: Api, repo: string, ref: string) {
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
