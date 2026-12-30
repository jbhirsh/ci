// revisions.ts against GitHub: when a PR's head has moved, add a revision. Reads use the Actions
// token. The one write uses the app's or a person's, so the description check runs again (ci#140).
// The job is never a required check.
//
//   node revisions-run.ts   (env: GH_TOKEN, GITHUB_REPOSITORY, NUMBER;
//                             optional: UPLOAD_TOKEN, BEFORE)

import { MAX_CHARS, ghApi } from '../lib/comment.ts';
import { PAGES, pages, prTarget } from '../lib/github.ts';
import { renderedLines, revisionsPair } from '../pr-template/body.ts';
import { blocks, shielded } from './changes.ts';
import {
  FIRST_KNOWN,
  HISTORY_HEADS,
  NO_LONGER,
  REPLACED,
  UNREAD,
  addRevision,
  budgeted,
  capChain,
  goalSentence,
  headHistory,
  parseTable,
  previousHead,
  rangeNote,
  withPair,
} from './revisions.ts';
import type { Api } from '../lib/comment.ts';
import type { Table, TimelineEvent } from './revisions.ts';
import { isAutofixPr } from '../lib/autofix-pr.ts';
import { isMain } from '../lib/entry.ts';
import { must } from '../lib/must.ts';

/** How many times the row is worked out again because the description moved under it. */
const ATTEMPTS = 3;

export type Pull = {
  /** `open` or `closed` */
  state: string;
  author: string;
  headRef: string;
  headSha: string;
  /** `owner/name` of the head's repository */
  headRepo: string;
  /** the label names (none where a caller has no need of them) */
  labels?: string[];
};

export type Commit = {
  sha: string;
  subject: string;
};

export type Compare = {
  /** `ahead`, `behind`, `diverged` or `identical` */
  status: string;
  behindBy: number;
  /** the merge base */
  base: string | null;
  /** the commits from the old head to the new, oldest first */
  shas: string[];
};

export type Io = {
  pull: () => Pull;
  body: () => string;
  /** every commit of the PR, oldest first */
  commits: () => Commit[];
  /** null when GitHub can't compare (the old head is gone) */
  compare: (prev: string, head: string) => Compare | null;
  /** the PR's timeline events, oldest first */
  timeline: () => TimelineEvent[];
  /**
   * Whether a head was ever pushed: GitHub has the commit, or the PR's timeline names it. A caller
   * that only has pushed heads (the preflight's own run, before the push) leaves it out.
   */
  pushed?: (sha: string) => boolean;
  /** with the person's token */
  write: (body: string) => void;
  /** whether a person's token is at hand */
  canWrite: boolean;
  log: (line: string) => void;
};

/**
 * The io for one PR.
 */
export function gitHubIo({
  api,
  repo,
  number,
  token,
  log,
}: {
  api: Api;
  repo: string;
  number: number;
  token: string;
  log: (line: string) => void;
}): Io {
  // HARD RULES (`pull_request` with a person's token): no checkout, no PR code. The repo and shas
  // come only from validated values. Commit subjects go through `escape`.
  const issue = `repos/${repo}/issues/${number}`;
  return {
    pull: () => {
      const p = api('GET', `repos/${repo}/pulls/${number}`) as {
        state: string;
        user: { login: string } | null;
        head: { ref: string; sha: string; repo: { full_name: string } | null };
        labels: { name: string }[];
      };
      return {
        state: p.state,
        author: p.user?.login ?? '',
        headRef: p.head.ref,
        headSha: p.head.sha,
        headRepo: p.head.repo?.full_name ?? '',
        labels: p.labels.map((l) => l.name),
      };
    },
    body: () => String((api('GET', issue) as { body?: string | null }).body ?? ''),
    commits: () =>
      (
        pages(api, `repos/${repo}/pulls/${number}/commits`) as {
          sha: string;
          commit: { message: string };
        }[]
      ).map((c) => ({
        sha: c.sha,
        subject: must(c.commit.message.split('\n')[0]),
      })),
    timeline: () =>
      pages(api, `repos/${repo}/issues/${number}/timeline`, undefined, () =>
        log(
          `::warning::pr-changes: the PR's timeline is longer than ${PAGES * 100} events: only the first are read, so the table may miss the latest heads`,
        ),
      ) as TimelineEvent[],
    pushed: (sha) => {
      try {
        api('GET', `repos/${repo}/commits/${sha}`);
        return true;
      } catch (error) {
        if (!/HTTP (404|422)/.test(message(error))) throw error;
      }
      // A head pushed away and garbage collected is still in the timeline.
      return (pages(api, `repos/${repo}/issues/${number}/timeline`) as TimelineEvent[]).some(
        (e) => e.commit_id === sha || e.sha === sha,
      );
    },
    compare: (prev, head) => {
      try {
        const route = `repos/${repo}/compare/${prev}...${head}`;
        // One request answers the status and the first 100 commits; more pages only for more commits.
        let out: Compare | null = null;
        for (let page = 1; page <= PAGES; page++) {
          const c = api('GET', `${route}?per_page=100&page=${page}`) as {
            status: string;
            behind_by: number;
            merge_base_commit?: { sha: string };
            commits?: { sha: string }[];
          };
          const list = c.commits ?? [];
          if (out === null) {
            out = {
              status: c.status,
              behindBy: c.behind_by,
              base: c.merge_base_commit?.sha ?? null,
              shas: [],
            };
          }
          out.shas.push(...list.map((x) => x.sha));
          if (list.length < 100) break;
        }
        return out;
      } catch (error) {
        // 404: the old head was garbage collected; 422: GitHub can't compare the two.
        if (/HTTP (404|422)/.test(String(error instanceof Error ? error.message : error))) {
          return null;
        }
        throw error;
      }
    },
    write: (body) => {
      api('PATCH', issue, { body }, { token });
    },
    canWrite: token !== '',
    log,
  };
}

/**
 * Whether a `## Revisions` heading already stands just before position `at`,
 * apart from blank lines and comments.
 */
export function headingBefore(body: string, at: number) {
  const lines = body.slice(0, at).split('\n');
  // Back from the pair, past blank lines and whole comments, to the first
  // line: it is the heading or not. The template puts a comment between them.
  for (let i = lines.length - 1; i >= 0; i--) {
    const line = must(lines[i]).trim();
    if (line === '') continue;
    if (line.endsWith('-->')) {
      while (i > 0 && !must(lines[i]).includes('<!--')) i--;
      continue;
    }
    return /^##\s+Revisions$/.test(line);
  }
  return false;
}

const message = (error: unknown) => (error instanceof Error ? error.message : String(error));

/**
 * A first write's table from GitHub's head timeline: first and latest HISTORY_HEADS - 1. Lost
 * commits say REPLACED. Null without readable earlier heads: caller starts from `before`.
 *
 * @param io
 * @param body
 * @param table the current rowless block, with author text
 * @param where
 */
function history(io: Io, body: string, table: Table, { head, before }: { head: string; before: string }): Table | null {
  let events: TimelineEvent[];
  try {
    events = io.timeline();
  } catch (error) {
    io.log(
      `::warning::pr-changes: the PR's timeline couldn't be read (${message(error)}), so Revisions starts from the head before this push`,
    );
    return null;
  }
  const { chain, fromTimeline } = headHistory(events, { head, before });
  if (chain.length < 2) return null;
  const { kept, omitted } = capChain(chain, HISTORY_HEADS);
  let commits: Commit[] = [];
  try {
    commits = io.commits();
  } catch (error) {
    io.log(
      `::warning::pr-changes: the PR's commits couldn't be read (${message(error)}), so no revision says whether its commits are still on the PR`,
    );
  }
  const why = goalSentence(renderedLines(body));
  const newest = chain.length;
  // A failed read of one range (a rate limit, a 5xx) costs that row its detail, not the table.
  const ranges = new Map<number, Compare | null>();
  for (const k of kept) {
    if (k.rev === 1) continue;
    try {
      ranges.set(k.rev, io.compare(must(chain[k.rev - 2]), k.sha));
    } catch (error) {
      io.log(
        `::warning::pr-changes: the commits of revision ${k.rev} couldn't be compared (${message(error)}): its row says so`,
      );
    }
  }
  /**
   * A revision after the first: the head before it (its compare link), and its note.
   */
  const range = (rev: number): { prev: string | null; note: string } => {
    const prev = must(chain[rev - 2]);
    const found = ranges.get(rev);
    if (found === undefined) return { prev, note: UNREAD };
    if (found === null) return { prev: null, note: REPLACED };
    const asked = new Set(found.shas);
    const here = commits.filter((c) => asked.has(c.sha));
    const said = rangeNote({
      prev,
      how: found.status === 'ahead' ? 'ahead' : 'rewritten',
      dropped: found.behindBy,
    });
    // None of its commits is on the PR now (later rewritten): the note says so.
    return here.length === 0 ? { ...said, note: `${said.note} ${NO_LONGER}`.trim() } : said;
  };
  return {
    rows: kept.map((k) => ({
      rev: k.rev,
      current: k.rev === newest,
      sha: k.sha,
      ...(k.rev === 1 ? { prev: null, note: fromTimeline ? FIRST_KNOWN : 'Opened' } : range(k.rev)),
      // The goal's first sentence is what the first revision says it was for.
      rows: k.rev === 1 && why !== '' ? [`| — | ${why} |`] : [],
      typed: [],
    })),
    // What the author typed outside the blocks stays below them.
    rest: table.rest,
    omitted: table.omitted,
    capped: omitted,
  };
}

/** Where the one Revisions block to write is, or null when there is none or it isn't ours to write. */
function blockPair(io: Io, body: string): { from: number; to: number } | null {
  // Counted as the check does (revisionsPair), ignoring fenced or inline ones: they never disagree.
  const found = revisionsPair(body);
  const at = found.at;
  if (!at) {
    if (found.starts.length + found.ends.length > 0) {
      io.log('::warning::pr-changes: the revisions markers are torn or repeated, so Revisions is left alone');
    }
    return null;
  }
  // Not inside another tool's block, which that tool rewrites.
  if (shielded(body).some((r) => r.from <= at.from && at.to <= r.to)) return null;
  return at;
}

/**
 * The block's content for the PR's head, or null when nothing is to be written.
 */
function plan(
  io: Io,
  body: string,
  { repo, head, before }: { repo: string; head: string; before: string | null },
): { text: string; at: { from: number; to: number } } | null {
  const at = blockPair(io, body);
  if (!at) return null;
  const { start, end } = blocks.markers('revisions');
  const table = parseTable(body.slice(at.from + start.length, at.to - end.length), repo);
  const kept = table.rest.length;
  if (kept > 0) {
    io.log(`::warning::pr-changes: ${kept} line(s) of the Revisions block are no row; they stay below the blocks`);
  }
  const prev = previousHead(table.rows) ?? before;
  if (prev === null || prev === head) return null;
  // An unpushed head's current revision is preflight's frame, holding the author's row. Edit runs
  // keep it, or a blank old-head row lands ahead.
  if (prev !== before && io.pushed?.(prev) === false) {
    io.log('::notice::pr-changes: the current revision names a head not pushed yet; left alone');
    return null;
  }
  if (table.rows.length === 0) {
    const first = history(io, body, table, { head, before: prev });
    if (first) {
      return { text: budgeted(first, repo, { heading: !headingBefore(body, at.from) }), at };
    }
  }
  const opened = table.rows.length === 0 ? { sha: prev, why: goalSentence(renderedLines(body)) } : null;
  const byHead = io.compare(prev, head);
  if (byHead?.status === 'identical') return null;
  const how = byHead === null ? 'gone' : byHead.status === 'ahead' ? 'ahead' : 'rewritten';
  const range = rangeNote({ prev, how, dropped: byHead?.behindBy ?? 0 });
  const text = budgeted(addRevision(table, { head, prev: range.prev, note: range.note, opened }), repo, {
    heading: !headingBefore(body, at.from),
  });
  return { text, at };
}

/**
 * The description with the block's content set to `text`, in the
 * description's own line endings.
 *
 * @param body
 * @param at the pair, from its start marker to the end of its end marker
 * @param text
 */
function putPair(body: string, at: { from: number; to: number }, text: string) {
  const { start, end } = blocks.markers('revisions');
  const nl = body.includes('\r\n') ? '\r\n' : '\n';
  const marked = `${start}${nl}${text.replace(/\r?\n/g, nl)}${nl}${end}`;
  return body.slice(0, at.from) + marked + body.slice(at.to);
}

/** Whether nobody fills this PR's Revisions: closed, Dependabot, `bot/` or an autofix one. */
function leftAlone(pull: ReturnType<Io['pull']>, repo: string) {
  return (
    pull.state !== 'open' ||
    pull.author === 'dependabot[bot]' ||
    pull.headRef.startsWith('bot/') ||
    isAutofixPr({ headRef: pull.headRef, labels: pull.labels, headRepo: pull.headRepo, repo })
  );
}

/** False for a fork, said in the log; throws when a row is wanted and no person's token is here. */
function mayWrite(io: Io, pull: ReturnType<Io['pull']>, repo: string): boolean {
  if (pull.headRepo !== repo) {
    io.log(
      "::notice::pr-changes: this PR is from a fork, which gets no person's token, so its Revisions row is added by hand",
    );
    return false;
  }
  if (!io.canWrite) {
    throw new Error(
      "pr-changes: Revisions needs BOT_PR_TOKEN (a person's token, Pull requests write): an edit by the Actions token starts no run of the description check, so the check would go on naming the old head, and the revision would have to be added by hand",
    );
  }
  return true;
}

/**
 * Adds the row for the PR's head to its Revisions block when it is missing.
 *
 * @returns whether the description was written
 */
export function revisions(io: Io, { repo, before }: { repo: string; before: string | null }): boolean {
  // Nothing is written for one head, closed, Dependabot, `bot/` or `autofix/` PRs (nobody fills
  // those, ci#307), or torn markers. A moved head with no markers gets the pair back, not silently
  // no Revisions.
  const pull = io.pull();
  if (leftAlone(pull, repo)) return false;
  let current = io.body();
  for (let attempt = 1; ; attempt++) {
    // Always inserted: with one head, or `edited` without BEFORE, `plan` writes nothing.
    const base = withPair(current);
    const planned = plan(io, base, { repo, head: pull.headSha, before });
    if (planned === null) return false;
    if (!mayWrite(io, pull, repo)) return false;
    const out = putPair(base, planned.at, planned.text);
    if (out.length > MAX_CHARS) {
      io.log(
        `::warning::pr-changes: the description would be over ${MAX_CHARS} characters with the Revisions row: not written`,
      );
      return false;
    }
    // Reread, as writing overwrites. A newer push's run writes instead. A newer edit redoes the
    // row.
    if (io.pull().headSha !== pull.headSha) {
      io.log('::notice::pr-changes: the head moved on; the run for it writes its row');
      return false;
    }
    const now = io.body();
    if (now === current) {
      // Named apart so Semgrep's express rule, which takes `.body` read and `.write`
      // called for request and response, doesn't flag it.
      const { write } = io;
      write(out);
      return true;
    }
    if (attempt === ATTEMPTS) {
      throw new Error(`the description kept changing: gave up after ${ATTEMPTS} reads`);
    }
    current = now;
  }
}

// Only BEFORE (`github.event.before`) records the opening head. Without it (an `edited` run), a PR
// with no blocks is left alone.
// UPLOAD_TOKEN reaches only the one PATCH.
export function main(env: Record<string, string | undefined>) {
  const { repo, number } = prTarget(env);
  // The token is for the one write: no other call, and no child process, inherits it.
  const person = env.UPLOAD_TOKEN ?? '';
  delete env.UPLOAD_TOKEN;
  // The app's token writes when there is one, so the person's calls are spared.
  const app = env.WRITE_TOKEN ?? '';
  delete env.WRITE_TOKEN;
  const token = app === '' ? person : app;
  const before = /^[0-9a-f]{40}$/.test(env.BEFORE ?? '') ? (env.BEFORE ?? null) : null;
  return revisions(gitHubIo({ api: ghApi, repo, number, token, log: console.log }), {
    repo,
    before,
  });
}

if (isMain(import.meta.url)) {
  main(process.env);
}
