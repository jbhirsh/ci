// Writes a description's generated parts in-session (ci#227), like CI's `PR changes`, leaving
// words:
//
//   node pr-template/describe.ts body.md
//
// Fills change pairs (plain counts) and HEAD's Revisions frame, then prints check gaps, exiting 1 if any.
// Order: commit, run, write, push.

import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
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
import { isMain } from '../lib/entry.ts';
import { must } from '../lib/must.ts';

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
 * The `owner/name` a remote URL points at, whatever the host (a cloud session's is a local proxy).
 *
 * @param url
 */
export function repoOf(url: string): string | null {
  const bare = url
    .trim()
    .replace(/\/$/, '')
    .replace(/(?<=[^/])\.git$/, '');
  const m = /(?<![^/:])([^/:]+)\/([^/]+)$/.exec(bare);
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
    const m = /^(\d+|-)\t(\d+|-)\t(.*)/s.exec(must(parts[i]));
    if (!m) continue;
    const [, added, removed, name] = m;
    // A rename or a copy: the path is empty here, and the old and new paths follow.
    const file = name === '' ? parts[(i += 2)] : name;
    files.push({ path: must(file), added: Number(added) || 0, removed: Number(removed) || 0 });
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
      const parentCount = must(parents).trim() === '' ? 0 : must(parents).trim().split(/\s+/).length;
      return {
        sha: must(sha),
        subject: must(subject),
        parents: parentCount,
        // GitHub's login ends in `[bot]`; locally the name or the noreply email carries it.
        bot: /\[bot\]/.test(must(an) + must(ae)) || (an === '' && /\[bot\]/.test(must(cn) + must(ce))),
        files:
          parentCount > 1
            ? []
            : parseNumstat(
                sh('git', ['diff-tree', '-r', '-M', '--root', '--no-commit-id', '--numstat', '-z', must(sha)]),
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
  const found = api('GET', `repos/${repo}/pulls?state=open&head=${encodeURIComponent(`${owner}:${branch}`)}`) as {
    number: number;
    base: { ref: string };
    head: { sha: string };
    user: { login: string };
  }[];
  const [pr] = found;
  return pr ? { number: pr.number, base: pr.base.ref, head: pr.head.sha, author: pr.user.login } : null;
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
    status: base === prev ? 'ahead' : base === head ? 'behind' : 'diverged',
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
 * Drops never-pushed heads' (amended, rebased) rows, which would double a push.
 *
 * @param body
 * @param repo
 * @param keep kept heads: GitHub's and HEAD
 * @returns the description and the author's rows taken out
 */
export function dropUnpushed(body: string, repo: string, keep: readonly string[]): { body: string; rows: string[] } {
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
  const text = renderTable({ ...table, rows: left.map((r) => ({ ...r, current: r === last })) }, repo, {
    heading: !headingBefore(body, found.from),
  });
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
  if (repo === null) throw new Error("describe: can't tell the repository from the `origin` remote");
  const branch = run('git', ['rev-parse', '--abbrev-ref', 'HEAD']).trim();
  const head = run('git', ['rev-parse', 'HEAD']).trim();
  const pull = findPull(api, repo, branch);
  const base = pull?.base ?? (api('GET', `repos/${repo}`) as { default_branch: string }).default_branch;
  run('git', ['fetch', '--quiet', 'origin', base]);
  // As CI: API base and head, no merges or bots. Commits come from git, as new ones aren't on GitHub
  // yet. Its line counts differ from GitHub's only on binaries and huge diffs.
  const all = localCommits(run, `origin/${base}`);
  // File links use the PR's number, or the next free one. CI rewrites them on `opened` if another
  // PR took it first.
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
    commits: () => all.map(({ sha, subject }) => ({ sha, subject })),
    compare: (prev, to) => localCompare(run, prev, to),
    timeline: () => (pull ? (pages(api, `repos/${repo}/issues/${pull.number}/timeline`) as TimelineEvent[]) : []),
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
  if (argv.length !== 1) {
    console.error('usage: node pr-template/describe.ts <description file>');
    return 2;
  }
  const file = must(argv[0]);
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

if (isMain(import.meta.url)) {
  process.exitCode = await main(process.argv.slice(2));
}
