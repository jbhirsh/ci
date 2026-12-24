// Keeps one comment on a workflow run's pull request with every job's
// summary in it: each job's verdict, its report and what needs attention
// (render.ts section, which summary.ts leaves in the job's artifact as
// section.md). job-reports.yml's comment job runs it, through
// comment/action.yml, at the end of each run that feeds job-reports, green
// or red: as the run's last job, or after it finishes. Only that job writes the comment, never the jobs themselves, so
// jobs that finish together can't overwrite each other.
//
// The first run makes the comment and later ones edit it in place, so it
// never goes stale and an edit notifies nobody. An app can feed job-reports
// from two workflows (BoardGames' CI and E2E): each run replaces only its
// own workflow's sections, found by the hidden marker each starts with, and
// keeps the other's, labelled when they're from an earlier commit. Sections
// go by workflow name, then by the jobs' order in the run.
//
// Started by workflow_run it reports the commit's other finished runs too
// (siblings.ts), as their own jobs may have been cancelled while waiting. It
// then replaces each of those workflows' sections, not only its own.
//
// Runs for one pull request take turns (the comment job's concurrency group
// in job-reports.yml), and each reads the comment again just before writing
// it. A run for a commit that's no longer the pull request's head writes
// nothing, so an older run never overwrites a newer one.
//
// It never fails the job: no pull request (a push to main), a token that
// can't comment (a caller that doesn't grant pull-requests: write, a
// Dependabot or fork token) and any other API error are logged and skipped.
//
//   node comment.ts   (env: RUN_ID, GITHUB_REPOSITORY, GH_TOKEN, GITHUB_EVENT_NAME)

import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { MAX_CHARS, findComment as findMarked, ghApi, statusOf } from '../lib/comment.ts';
import { artifactName } from './history.ts';
import { cell } from './render.ts';
import { pagesBase } from './report.ts';
import type { Api } from '../lib/comment.ts';
import { isMain } from '../lib/entry.ts';
import { noReports, runsPath, siblingsOf, workflowOf } from './siblings.ts';

/** Downloads a run's job-summary-* artifacts into a folder, throwing when there are none. */
export type Download = (runId: string, dir: string) => void;

/** One job's part of the comment. */
export type Section = {
  /** the workflow's name */
  workflow: string;
  /** its job-summary artifact's slug */
  job: string;
  /** the commit its run was for */
  sha: string;
  /** its Markdown (render.ts section) */
  text: string;
};

/** The run that last updated the comment, for its footer. */
export type Updater = { workflow: string; number: number; url: string };

/** What a run looks like to the API, as far as this reads it. */
export type RunInfo = {
  /** its workflow's name */
  name: string;
  run_number: number;
  head_sha: string;
  html_url: string;
  pull_requests?: { number: number; url?: string }[];
};

/** What every job-summary artifact's name starts with (history.ts's artifactName). */
const ARTIFACT_PREFIX = 'job-summary-';

/** The marker the comment starts with, to find it again. */
export const MARKER = '<!-- job-reports -->';
// Who posts it (lib/comment.ts), the most it may hold, how many pages are
// read looking for it, and the status of a failed call: shared with visual review's
// table.
export { AUTHOR, MAX_CHARS, PAGES, statusOf } from '../lib/comment.ts';
/** Where a section ends. */
export const END = '<!-- job-reports:end -->';

const SECTION =
  /^<!-- job-reports:section workflow=(\S*) job=(\S*) sha=(\S*) -->\n([\s\S]*?)\n<!-- job-reports:end -->$/gm;

/**
 * Text with any lone surrogate replaced, which encodeURIComponent can't
 * take.
 */
function wellFormed(text: string) {
  return text.replace(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g, '�');
}

/**
 * A marker's value: no space, nothing that would end the comment.
 */
const encode = (value: string) => encodeURIComponent(wellFormed(value));

/**
 * A section's text as the comment holds it: trimmed, with nothing that
 * could open a marker of its own, and no `@mention`: a test named for a
 * scoped package ("@types/node") would otherwise notify whoever holds that
 * name, so a zero-width space goes after each @ that starts one. Cleaning
 * twice changes nothing.
 */
export function clean(text: string) {
  return text
    .replace(/\r/g, '')
    .replace(/<!--/g, '&lt;!--')
    .replace(/@(?=[\w-])/g, '@​')
    .trim();
}

/**
 * The sections a comment holds, in its order, each workflow and job once
 * (the first). Anything else in it (the heading, notes, the footer, text
 * someone added) is left out, as are markers that don't decode.
 */
export function parseSections(body: string): Section[] {
  const sections: Section[] = [];
  const seen = new Set();
  for (const m of body.replace(/\r\n/g, '\n').matchAll(SECTION)) {
    try {
      const section = {
        workflow: decodeURIComponent(m[1]),
        job: decodeURIComponent(m[2]),
        sha: decodeURIComponent(m[3]),
        text: m[4],
      };
      const key = JSON.stringify([section.workflow, section.job]);
      if (seen.has(key)) continue;
      seen.add(key);
      sections.push(section);
    } catch {
      // A marker someone edited into something that doesn't decode.
    }
  }
  return sections;
}

/**
 * The comment's sections once a run's are in: the run's workflow's (or
 * workflows') old sections replaced by its new ones (a job this run didn't
 * summarize goes too), every other workflow's kept, ordered by workflow name,
 * each workflow's in the order it came (the run's job order for this run's).
 *
 * @param existing
 * @param own the new ones, each workflow's in its run's job order
 * @param workflows the workflows `own` replaces
 */
export function mergeSections(existing: Section[], own: Section[], ...workflows: string[]): Section[] {
  const replaced = new Set(workflows.map(workflowOf));
  const all = [...existing.filter((s) => !replaced.has(workflowOf(s.workflow))), ...own];
  // Array.prototype.sort is stable: equal workflows keep the order they came in.
  return all.sort((a, b) => (a.workflow < b.workflow ? -1 : a.workflow > b.workflow ? 1 : 0));
}

/**
 * A commit as people read it, or '' for what isn't one.
 */
const short = (sha: string) => (/^[0-9a-f]{7,40}$/i.test(sha) ? sha.slice(0, 7) : '');

/**
 * One section as the comment holds it: its marker, its text, its end, and
 * a note when it's from an earlier commit than the comment's.
 *
 * @param s
 * @param head the commit the comment is for
 */
function block(s: Section, head: string) {
  const marker = `<!-- job-reports:section workflow=${encode(s.workflow)} job=${encode(s.job)} sha=${encode(s.sha)} -->`;
  const lines = [marker, clean(s.text), END];
  if (s.sha !== head) {
    const sha = short(s.sha);
    lines.push(`<sub>From an earlier commit${sha ? `, \`${sha}\`` : ''}.</sub>`);
  }
  return lines.join('\n');
}

/**
 * The comment: a heading naming the commit, each section, and a footer
 * naming the run that last updated it, cut to MAX_CHARS with a note
 * pointing to the reports.
 *
 * @param repo owner/name
 * @param head the commit
 * @param sections in order
 * @param by
 */
export function composeComment(repo: string, head: string, sections: Section[], by: Updater): string {
  const top = `${MARKER}\n### Job reports · \`${short(head) || 'unknown'}\``;
  const footer = `<sub>Updated by Job reports after each run, last after [${cell(by.workflow)} #${by.number}](${by.url}).</sub>`;
  const site = pagesBase(repo);
  const note = `…cut here: the comment would be over GitHub's limit of 65,536 characters. Every job's summary is on its run's page${site ? `, and its report on [the reports site](${site})` : ''}.`;
  const parts = [top];
  let used = top.length + footer.length + 2;
  const room = MAX_CHARS - note.length - 2;
  for (const s of sections) {
    const whole = block(s, head);
    if (used + whole.length + 2 <= room) {
      parts.push(whole);
      used += whole.length + 2;
      continue;
    }
    // Cut this one at a line, keeping its marker so a later run still
    // finds it, and leave out the rest.
    const lines = clean(s.text).split('\n');
    while (lines.length) {
      const cut = block({ ...s, text: lines.join('\n') }, head);
      if (used + cut.length + 2 <= room) {
        parts.push(cut);
        break;
      }
      lines.pop();
    }
    parts.push(note);
    break;
  }
  parts.push(footer);
  return parts.join('\n\n');
}

/**
 * The first line of what went wrong, for a log.
 */
function reason(error: unknown) {
  const e = (error ?? {}) as { stderr?: unknown };
  const text =
    (typeof e.stderr === 'string' && e.stderr.trim()) || (error instanceof Error ? error.message : String(error));
  return text.split('\n').find((l) => l.trim() && !l.startsWith('Command failed')) ?? text;
}

/**
 * The run's own sections, from the folder its artifacts were downloaded
 * into: each job-summary-<job>/section.md, in the run's job order (jobs
 * the order doesn't name last, by name).
 *
 * @param dir
 * @param order by artifact slug
 * @param workflow
 * @param sha
 */
export function readSections(dir: string, order: Map<string, number>, workflow: string, sha: string): Section[] {
  return readdirSync(dir)
    .filter((name) => name.startsWith(ARTIFACT_PREFIX))
    .filter((name) => existsSync(path.join(dir, name, 'section.md')))
    .map((name) => name.slice(ARTIFACT_PREFIX.length))
    .sort((a, b) => (order.get(a) ?? Infinity) - (order.get(b) ?? Infinity) || (a < b ? -1 : 1))
    .map((job) => ({
      workflow,
      job,
      sha,
      text: readFileSync(path.join(dir, `${ARTIFACT_PREFIX}${job}`, 'section.md'), 'utf8'),
    }))
    .filter((s) => clean(s.text));
}

/**
 * The run's jobs in their order, by artifact slug; none when the API won't
 * say.
 */
export function jobOrder(api: Api, repo: string, runId: string): Map<string, number> {
  try {
    const answer = api('GET', `repos/${repo}/actions/runs/${runId}/jobs?per_page=100`) as {
      jobs?: { name?: string }[];
    };
    const order: Map<string, number> = new Map();
    for (const [i, job] of (answer.jobs ?? []).entries()) {
      const slug = artifactName(String(job.name ?? '')).slice(ARTIFACT_PREFIX.length);
      if (!order.has(slug)) order.set(slug, i);
    }
    return order;
  } catch {
    return new Map();
  }
}

/**
 * The run's pull requests: those the run names (in this repository), or
 * else the open ones from this repository whose head is the run's commit.
 */
export function pullRequestsOf(api: Api, repo: string, run: RunInfo): number[] {
  const listed = (run.pull_requests ?? [])
    .filter((p) => !p.url || p.url.toLowerCase().includes(`/repos/${repo.toLowerCase()}/pulls/`))
    .map((p) => p.number);
  if (listed.length) return [...new Set(listed)];
  const found = api('GET', `repos/${repo}/commits/${run.head_sha}/pulls`) as unknown;
  if (!Array.isArray(found)) return [];
  return found
    .map((p) => p as { number: number; state?: string; head?: { repo?: { full_name?: string } | null } })
    .filter((p) => p.state === 'open' && String(p.head?.repo?.full_name ?? '').toLowerCase() === repo.toLowerCase())
    .map((p) => p.number);
}

/**
 * The comment this keeps on a pull request, or null before the first: the
 * marker alone could be anyone's, so it's also AUTHOR's.
 */
export function findComment(api: Api, repo: string, pr: number): { id: number; body: string } | null {
  return findMarked(api, repo, pr, MARKER);
}

/**
 * Puts the run's sections in one pull request's comment, making it or
 * editing it, unless the pull request has moved on to a newer commit.
 *
 * @returns what happened
 */
export function updateComment(api: Api, repo: string, pr: number, run: RunInfo, own: Section[]): string {
  const pull = api('GET', `repos/${repo}/pulls/${pr}`) as { head?: { sha?: string } };
  const head = pull?.head?.sha ?? '';
  if (head !== run.head_sha) {
    return `::notice::job-reports: #${pr} is at ${short(head) || 'another commit'} now, newer than this run's ${short(run.head_sha)}; its comment is left to that commit's runs.`;
  }
  // Read again just before writing, as another run may have written since.
  const existing = findComment(api, repo, pr);
  const sections = mergeSections(parseSections(existing?.body ?? ''), own, ...own.map((s) => s.workflow));
  const body = composeComment(repo, run.head_sha, sections, {
    workflow: run.name,
    number: run.run_number,
    url: run.html_url,
  });
  if (existing?.body === body) return `The job reports comment on #${pr} is already up to date.`;
  if (existing) {
    api('PATCH', `repos/${repo}/issues/comments/${existing.id}`, { body });
    return `Updated the job reports comment on #${pr}.`;
  }
  api('POST', `repos/${repo}/issues/${pr}/comments`, { body });
  return `Posted the job reports comment on #${pr}.`;
}

/**
 * What a failed call means for the log: a notice when the token may not
 * comment, a warning otherwise.
 */
export function explain(error: unknown, what: string) {
  const status = statusOf(error);
  if (status === 403) {
    return `::notice::job-reports: no comment on ${what}: the token can't write it (HTTP 403; the caller's job-reports workflow needs pull-requests: write, which a Dependabot or fork run never has).`;
  }
  return `::warning::job-reports: no comment on ${what}: ${reason(error)}`;
}

/** The log line for a run whose reports couldn't be downloaded. */
const unreadWarning = (id: string | number, error: unknown) =>
  `::warning::job-reports: run ${id}'s reports weren't read: ${reason(error)}`;

/**
 * Keeps the comment on each of the run's pull requests.
 *
 * @returns what happened, a line each
 */
export function keepComments(env: Record<string, string | undefined>, api: Api, download: Download): string[] {
  const repo = env.GITHUB_REPOSITORY ?? '';
  const runId = env.RUN_ID ?? '';
  if (!repo || !/^\d+$/.test(runId)) {
    return ['::warning::job-reports: GITHUB_REPOSITORY and RUN_ID are needed to comment.'];
  }
  const work = mkdtempSync(path.join(tmpdir(), 'job-reports-comment-'));
  try {
    const alongside = env.GITHUB_EVENT_NAME === 'workflow_run';
    const dirs = new Map<string, string>();
    /** A run's artifacts in a folder of their own: false when it uploaded none. */
    const fetch = (id: string): boolean => {
      const dir = mkdtempSync(path.join(work, 'job-reports-comment-'));
      dirs.set(id, dir);
      try {
        download(id, dir);
        return true;
      } catch (error) {
        // gh says this when the run uploaded no job-summary artifact; any other failure (auth,
        // network, the timeout) is not "no reports" and must not read as one.
        if (noReports(reason(error))) return false;
        throw error;
      }
    };
    let found = false;
    // Why the run's own reports weren't read. With siblings to look at, they are still commented.
    let failed: string | undefined;
    try {
      found = fetch(runId);
    } catch (error) {
      if (!alongside) return [`::warning::job-reports: no comment on run ${runId}: ${reason(error)}`];
      failed = unreadWarning(runId, error);
    }
    if (!found && !alongside) return [`Run ${runId} has no job reports, so no comment.`];
    const run = api('GET', `repos/${repo}/actions/runs/${runId}`) as RunInfo;
    const runs: [string, RunInfo][] = found ? [[runId, run]] : [];
    const warnings: string[] = failed ? [failed] : [];
    // Each workflow's newest run that couldn't be read.
    const unread = new Map<string, number>();
    const cannotRead = (name: string, id: number) => {
      const workflow = workflowOf(name);
      unread.set(workflow, Math.max(id, unread.get(workflow) ?? 0));
    };
    if (failed) cannotRead(run.name, Number(runId));
    if (alongside) {
      let listed: unknown = null;
      try {
        listed = api('GET', runsPath(repo, run.head_sha));
      } catch (error) {
        warnings.push(`::warning::job-reports: the commit's other runs weren't listed: ${reason(error)}`);
      }
      for (const other of siblingsOf(listed, repo, Number(runId))) {
        try {
          if (fetch(String(other.id))) runs.push([String(other.id), other]);
        } catch (error) {
          warnings.push(unreadWarning(other.id, error));
          cannotRead(other.name, other.id);
        }
      }
    }
    if (!runs.length) return failed ? warnings : [`Run ${runId} has no job reports, so no comment.`, ...warnings];
    // One run a workflow, its newest: an older one's sections are out of date.
    const newest = new Map<string, [string, RunInfo]>();
    for (const entry of runs.sort(([a], [b]) => Number(a) - Number(b))) newest.set(workflowOf(entry[1].name), entry);
    // An older run must not stand in for an unread newer one: the comment keeps what it has.
    for (const [workflow, id] of unread) {
      if (Number(newest.get(workflow)?.[0]) < id) newest.delete(workflow);
    }
    const own = [...newest.values()].flatMap(([id, info]) =>
      readSections(dirs.get(id) ?? work, jobOrder(api, repo, id), info.name, info.head_sha),
    );
    if (!own.length) return [`Run ${runId} has no job sections, so no comment.`, ...warnings];
    const prs = pullRequestsOf(api, repo, run);
    if (!prs.length) return [`Run ${runId} has no open pull request, so no comment.`, ...warnings];
    const posted = prs.map((pr) => {
      try {
        return updateComment(api, repo, pr, run, own);
      } catch (error) {
        return explain(error, `#${pr}`);
      }
    });
    return [...posted, ...warnings];
  } catch (error) {
    return [explain(error, `run ${runId}`)];
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

const realDownload =
  (env: Record<string, string | undefined>): Download =>
  (runId, dir) => {
    execFileSync(
      'gh',
      ['run', 'download', runId, '--repo', env.GITHUB_REPOSITORY ?? '', '--pattern', 'job-summary-*', '--dir', dir],
      { stdio: ['ignore', 'pipe', 'pipe'], timeout: 120_000 },
    );
  };

/**
 * Logs what happened. Never throws.
 */
export function main(
  env: Record<string, string | undefined> = process.env,
  api: Api = ghApi,
  download: Download = realDownload(env),
) {
  try {
    for (const line of keepComments(env, api, download)) console.log(line);
  } catch (error) {
    console.log(explain(error, 'this run'));
  }
}

if (isMain(import.meta.url)) main();
