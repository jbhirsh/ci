// Writes a PR description's generated parts in the author's own session
// (ci#227), so that the agent writes only words and the description check
// finds nothing missing. `PR changes` writes these in CI after a push; here
// the same functions write them before it, from the checkout:
//
//   node pr-template/describe.ts body.md
//
// It reads the description from the file and writes it back with:
//   - each `pr-changes:change:N` pair filled (the commit's title, link and
//     files), by `changes()` of pr-changes/run.ts, with plain counts since a
//     session has no token to attach the pictures CI draws (CI upgrades them);
//   - the Revisions frame for the checkout's HEAD (its head link, compare link
//     and an empty row for the author), by `revisions()` of
//     pr-changes/revisions-run.ts.
// It then prints what the description check would say about the result,
// which is what is left for the author: the why under each change and the
// Revisions row. It exits 1 while anything is left.
//
// The order is: commit, run this, write the words, push. The new head is the
// local HEAD as soon as it is committed, so its row needs no push. Run it
// again after an amend or a rebase: a revision it wrote for a head that never
// reached GitHub is taken out first (its rows carried over), so one push is one
// revision. With no PR yet (the first create), the
// number in the file links is the next free one; CI's own run rewrites the
// links on `opened` if another PR took it first.
//
// The same data as CI where it can be: the PR's base and its head on GitHub
// come from the API, the commits and their files from `git` (the new commits
// are not on GitHub yet), skipping merges and bots as run.ts does (an author
// or committer whose name or email carries `[bot]`). The line counts are
// `git diff-tree --numstat -M`'s, which agree with GitHub's except on
// binary files and very large diffs. Revisions' history is the PR's timeline
// as `revisions-run.ts` reads it, with the commits in a range found locally.
//
// `git` and `gh` are run through `Sh`, which tests replace.

import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { ghApi } from '../lib/comment.ts';
import { pages } from '../lib/github.ts';
import { blocks } from '../pr-changes/changes.ts';
import { headingBefore, revisions } from '../pr-changes/revisions-run.ts';
import { parseTable, renderTable } from '../pr-changes/revisions.ts';
import { changes } from '../pr-changes/run.ts';
import { bodyProblems, revisionsPair } from './body.ts';
import type { Api } from '../lib/comment.ts';
import type { Commit } from '../pr-changes/changes.ts';
import type { TimelineEvent } from '../pr-changes/revisions.ts';
import type { Io as ChangesIo } from '../pr-changes/run.ts';
import type { Compare, Io as RevisionsIo } from '../pr-changes/revisions-run.ts';

/** Runs `git` or `gh` and returns its output; throws when it fails. */
export type Sh = (command: 'git' | 'gh', args: string[]) => string;

/**
 * `Sh` in a directory.
 *
 * @param cwd
 * @param env the environment the command gets
 */
export const shIn =
  (cwd?: string, env: NodeJS.ProcessEnv = process.env): Sh =>
  (command, args) =>
    execFileSync(command, args, {
      cwd,
      env,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
      timeout: 60_000,
      maxBuffer: 32 * 1024 * 1024,
    });

export const sh: Sh = shIn();

/** A commit of the branch, before bots and merges are told apart. */
export type Local = Commit & { parents: number; bot: boolean };

/**
 * The repository (`owner/name`) a remote URL points at, whatever the host in
 * front of it (a cloud session's remote is a local proxy).
 *
 * @param url
 */
export function repoOf(url: string): string | null {
  const m = /([^/:]+)\/([^/]+?)(?:\.git)?\/?$/.exec(url.trim());
  return m ? `${m[1]}/${m[2]}` : null;
}

/**
 * What `git diff-tree --numstat -z` printed, as files with their counts. A
 * rename is one file under its new path; a binary file counts 0 and 0.
 *
 * @param out
 */
export function parseNumstat(out: string): Commit['files'] {
  const parts = out.split('\0');
  const files: Commit['files'] = [];
  for (let i = 0; i < parts.length; i++) {
    const m = /^(\d+|-)\t(\d+|-)\t(.*)$/s.exec(parts[i]);
    if (!m) continue;
    const [, added, removed, name] = m;
    // A rename or a copy: the path is empty here, and the old and new paths follow.
    const file = name === '' ? parts[(i += 2)] : name;
    files.push({ path: file, added: Number(added) || 0, removed: Number(removed) || 0 });
  }
  return files;
}

/**
 * The commits of the branch since `base`, oldest first.
 *
 * @param sh
 * @param base a ref the branch grew from
 */
export function localCommits(sh: Sh, base: string): Local[] {
  const log = sh('git', [
    'log',
    '--reverse',
    '--format=%H%x1f%P%x1f%an%x1f%ae%x1f%cn%x1f%ce%x1f%s%x1e',
    `${base}..HEAD`,
  ]);
  return log
    .split('\x1e')
    .map((r) => r.trim())
    .filter((r) => r !== '')
    .map((record) => {
      const [sha, parents, an, ae, cn, ce, subject] = record.split('\x1f');
      const parentCount = parents.trim() === '' ? 0 : parents.trim().split(/\s+/).length;
      return {
        sha,
        subject,
        parents: parentCount,
        // GitHub's login ends in `[bot]`; locally the name or the noreply email carries it.
        bot: /\[bot\]/.test(an + ae) || (an === '' && /\[bot\]/.test(cn + ce)),
        files:
          parentCount > 1
            ? []
            : parseNumstat(
                sh('git', [
                  'diff-tree',
                  '-r',
                  '-M',
                  '--root',
                  '--no-commit-id',
                  '--numstat',
                  '-z',
                  sha,
                ]),
              ),
      };
    });
}

/** The pull request of a branch, or null before the first create. */
export type Pull = { number: number; base: string; head: string; author: string };

/**
 * The open PR whose head is `owner:branch`.
 *
 * @param api
 * @param repo
 * @param branch
 */
export function findPull(api: Api, repo: string, branch: string): Pull | null {
  const owner = repo.split('/')[0];
  const found = api(
    'GET',
    `repos/${repo}/pulls?state=open&head=${encodeURIComponent(`${owner}:${branch}`)}`,
  ) as { number: number; base: { ref: string }; head: { sha: string }; user: { login: string } }[];
  const [pr] = found;
  return pr
    ? { number: pr.number, base: pr.base.ref, head: pr.head.sha, author: pr.user.login }
    : null;
}

/**
 * The compare `revisions()` asks for, from the local repository: GitHub
 * can't compare a head it doesn't have yet.
 *
 * @param sh
 * @param prev
 * @param head
 */
export function localCompare(sh: Sh, prev: string, head: string): Compare | null {
  try {
    sh('git', ['cat-file', '-e', `${prev}^{commit}`]);
  } catch {
    return null;
  }
  if (prev === head) return { status: 'identical', behindBy: 0, base: head, shas: [] };
  const base = sh('git', ['merge-base', prev, head]).trim() || null;
  const list = (range: string) =>
    sh('git', ['rev-list', '--reverse', range])
      .split('\n')
      .filter((s) => s !== '');
  const behindBy = list(`${head}..${prev}`).length;
  return {
    status: base === prev ? 'ahead' : behindBy > 0 && base === head ? 'behind' : 'diverged',
    behindBy,
    base,
    shas: list(`${prev}..${head}`),
  };
}

/** The Revisions block's content and where it stands, or null when the description has no clean pair. */
function revisionsBlock(body: string): { from: number; to: number; inner: string } | null {
  const at = revisionsPair(body).at;
  if (!at) return null;
  const { start, end } = blocks.markers('revisions');
  return {
    from: at.from,
    to: at.to,
    inner: body.slice(at.from + start.length, at.to - end.length),
  };
}

/**
 * A description with the Revisions rows of a head that never reached GitHub taken out: an earlier
 * run of this command for a commit since amended or rebased. Left in, the next frame would be a
 * second revision for one push, linking a commit GitHub never had.
 *
 * @param body
 * @param repo
 * @param keep the heads that stay: the PR's on GitHub, and HEAD
 * @returns the description and the author's rows of the revision taken out
 */
export function dropUnpushed(
  body: string,
  repo: string,
  keep: readonly string[],
): { body: string; rows: string[] } {
  const found = revisionsBlock(body);
  if (found === null) return { body, rows: [] };
  const table = parseTable(found.inner, repo);
  const newest = table.rows.reduce<(typeof table.rows)[number] | null>(
    (best, r) => (best === null || r.rev > best.rev ? r : best),
    null,
  );
  if (newest === null || keep.includes(newest.sha) || table.rows.length < 2) {
    return { body, rows: [] };
  }
  const left = table.rows.filter((r) => r !== newest);
  const last = left.reduce((best, r) => (r.rev > best.rev ? r : best));
  const text = renderTable(
    { ...table, rows: left.map((r) => ({ ...r, current: r === last })) },
    repo,
    { heading: !headingBefore(body, found.from) },
  );
  const { start, end } = blocks.markers('revisions');
  const nl = body.includes('\r\n') ? '\r\n' : '\n';
  return {
    body: `${body.slice(0, found.from)}${start}${nl}${text.replace(/\r?\n/g, nl)}${nl}${end}${body.slice(found.to)}`,
    rows: newest.rows,
  };
}

/**
 * The description with `rows` put in the revision for `head`, which has none yet.
 *
 * @param body
 * @param repo
 * @param head
 * @param rows the author's lines, as `dropUnpushed` returned them
 */
export function restoreRows(body: string, repo: string, head: string, rows: readonly string[]) {
  const found = revisionsBlock(body);
  if (found === null || rows.length === 0) return body;
  const table = parseTable(found.inner, repo);
  const target = table.rows.find((r) => r.sha === head);
  if (!target || target.rows.length > 0) return body;
  target.rows = [...rows];
  const text = renderTable(table, repo, { heading: !headingBefore(body, found.from) });
  const { start, end } = blocks.markers('revisions');
  const nl = body.includes('\r\n') ? '\r\n' : '\n';
  return `${body.slice(0, found.from)}${start}${nl}${text.replace(/\r?\n/g, nl)}${nl}${end}${body.slice(found.to)}`;
}

export type Options = {
  sh?: Sh;
  api?: Api;
  log?: (line: string) => void;
};

/**
 * Writes the generated parts into `body` for the checkout's HEAD.
 *
 * @returns the description, and what the check says is still to do
 */
export async function describe(
  body: string,
  { sh: run = sh, api = ghApi, log = console.log }: Options = {},
): Promise<{ body: string; todo: string[] }> {
  const repo = repoOf(run('git', ['config', '--get', 'remote.origin.url']));
  if (repo === null)
    throw new Error("describe: can't tell the repository from the `origin` remote");
  const branch = run('git', ['rev-parse', '--abbrev-ref', 'HEAD']).trim();
  const head = run('git', ['rev-parse', 'HEAD']).trim();
  const pull = findPull(api, repo, branch);
  const base =
    pull?.base ?? (api('GET', `repos/${repo}`) as { default_branch: string }).default_branch;
  run('git', ['fetch', '--quiet', 'origin', base]);
  const all = localCommits(run, `origin/${base}`);
  // The number the file links point at: the PR's, or the next free one.
  const number =
    pull?.number ??
    1 +
      Math.max(
        0,
        ...(
          api('GET', `repos/${repo}/issues?state=all&sort=created&direction=desc&per_page=1`) as {
            number: number;
          }[]
        ).map((i) => i.number),
      );

  let current = body;
  const read = () => current;
  const write = (text: string) => {
    current = text;
  };
  const ownCommits = all.filter((c) => c.parents < 2 && !c.bot);
  const changesIo: ChangesIo = {
    body: read,
    write,
    commits: () => ownCommits.map(({ sha, subject, files }) => ({ sha, subject, files })),
    verify: () => Promise.resolve(false),
    upload: null,
    ownEdit: false,
    log,
  };
  await changes(changesIo, { repo, number });

  const revisionsIo: RevisionsIo = {
    pull: () => ({
      state: 'open',
      author: pull?.author ?? '',
      headRef: branch,
      headSha: head,
      headRepo: repo,
    }),
    body: read,
    commits: () =>
      all.map((c) => ({ sha: c.sha, subject: c.subject, skipped: c.parents > 1 || c.bot })),
    compare: (prev, to) => localCompare(run, prev, to),
    timeline: () =>
      pull ? (pages(api, `repos/${repo}/issues/${pull.number}/timeline`) as TimelineEvent[]) : [],
    write,
    canWrite: true,
    log,
  };
  const dropped = dropUnpushed(current, repo, [head, ...(pull ? [pull.head] : [])]);
  current = dropped.body;
  revisions(revisionsIo, { repo, before: pull?.head ?? null });
  current = restoreRows(current, repo, head, dropped.rows);

  const pushed = pull !== null && pull.head !== head;
  return { body: current, todo: bodyProblems(current, head, { pushed }) };
}

export async function main(argv: string[], options: Options = {}): Promise<number> {
  const file = argv[0];
  if (file === undefined || argv.length !== 1) {
    console.error('usage: node pr-template/describe.ts <description file>');
    return 2;
  }
  const { body, todo } = await describe(readFileSync(file, 'utf8'), options);
  writeFileSync(file, body);
  const log = options.log ?? console.log;
  if (todo.length === 0) {
    log(`describe: ${file} is written and in the shared shape.`);
    return 0;
  }
  log(`describe: ${file} is written; still to do:`);
  for (const t of todo) log(`  - ${t}`);
  return 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exitCode = await main(process.argv.slice(2));
}
