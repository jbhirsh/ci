// Writes a job's summary and report beside recent runs, so slower steps and
// slower or flaky tests show. Sift's accessibility audit grew from 2 to 10 minutes unnoticed.
// Apps run it last, with `if: !cancelled()`. It never fails the job.
//
//     node summary.ts   (env: JOB, optional settings, GH_TOKEN)

import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { globSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { setOutput, summary } from '../lib/actions.ts';
import { parseResults } from '../probe/results.ts';
import { artifactName, current, history } from './history.ts';
import { parseJunit, settleReruns } from './junit.ts';
import { recorded } from './measures.ts';
import { buildModel, noteworthy, parts } from './model.ts';
import { render, section } from './render.ts';
import { pagesBase, report, reportUrl } from './report.ts';
import { changedFiles, locate, realGit, trackedFiles } from './source.ts';
import { telemetryFiles } from './telemetry.ts';
import { byTest, jobSeconds, stepRows } from './trends.ts';
import type { Gh } from './history.ts';
import type { Job, PastRun, Run } from './runs.ts';
import type { Results } from '../probe/results.ts';
import type { TestCase } from './junit.ts';
import type { Recorded } from './runs.ts';
import type { Git } from './source.ts';
import type { Sample } from './model.ts';
import { isMain } from '../lib/entry.ts';
import { must } from '../lib/must.ts';

/** How many earlier runs are compared. */
export const HISTORY = 9;
/** How long reading them may take, so the step can't hold the job up. */
export const HISTORY_MS = 60_000;
/** How far outside the job a CPU sample may fall and still be charted. */
export const LOAD_MARGIN = 60;

/**
 * The files the JUnit patterns match, each once, in order. A pattern's `*`
 * and `**` don't enter dot-folders; name one outright to read it.
 *
 * @param patterns one per line
 * @param glob
 */
export function reportFiles(patterns: string, glob: (pattern: string) => string[] = (p) => globSync(p)): string[] {
  const files = patterns
    .split('\n')
    .map((p) => p.trim())
    .filter(Boolean)
    .flatMap((p) => glob(p).sort());
  return [...new Set(files)];
}

/**
 * This run's tests, one per test, or null when no reports were asked for.
 */
export function readTests(
  patterns: string,
  read: (file: string) => string,
  glob?: (pattern: string) => string[],
): TestCase[] | null {
  if (!patterns.trim()) return null;
  const cases = reportFiles(patterns, glob).flatMap((f) => {
    try {
      return parseJunit(read(f), f);
    } catch {
      return [];
    }
  });
  return byTest(settleReruns(cases));
}

// The `dir` artifact holds the page and a record of tests, which the Actions
// API doesn't keep. section.md is for job-reports.yml's one PR comment.

/**
 * The record later runs read (parseRecord): tests and time so far, comparable as both stop at the summary.
 * Measurements make it version 3.
 */
export function record(job: string, tests: TestCase[] | null, seconds: number | null, measurements?: Recorded) {
  const kept = {
    version: 2,
    job,
    seconds,
    tests: tests?.map(({ name, seconds, result }) => ({ name, seconds, result })) ?? null,
  };
  return JSON.stringify(measurements ? { ...kept, version: 3, measurements } : kept);
}

// With MEASUREMENTS, the record is version 3, compared with main's runs of MEASUREMENTS_HISTORY_EVENT or this
// event; else version 2. A bench on PRs and pushes names `push` (ci#191).

/** A probe's results file, or none and a note why it can't be read. */
function readMeasurements(file: string, read: (file: string) => string): Results {
  try {
    return parseResults(JSON.parse(read(file)));
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    const code = (error as { code?: unknown } | null)?.code;
    const why =
      error instanceof SyntaxError ? 'not JSON' : code === 'ENOENT' || message === 'ENOENT' ? 'not there' : message;
    return { ...parseResults(null), notes: [`${file} couldn't be read: ${why}.`] };
  }
}

// Notes and CPU samples come from NOTES and LOAD files, else what note and sample-load left in RUNNER_TEMP
// (telemetry.ts).

/** The NOTES file: a JSON object or [label, value] pairs, for the report's Environment. */
export function parseNotes(text: string): [string, string][] {
  let data: unknown;
  try {
    data = JSON.parse(text) as unknown;
  } catch {
    return [['Notes', "couldn't be read: not JSON"]];
  }
  const pairs = Array.isArray(data)
    ? data.filter((p): p is [unknown, unknown] => Array.isArray(p) && p.length === 2)
    : typeof data === 'object' && data !== null
      ? Object.entries(data as Record<string, unknown>)
      : [];
  return pairs.map(([k, v]) => [String(k), String(v)]);
}

/**
 * CPU samples (LOAD) as `time,load,busy` rows, relative to the job's start. Drops headers, bad rows and ones
 * outside the job (LOAD_MARGIN; say milliseconds).
 *
 * @param text
 * @param start the job's start, milliseconds
 * @param seconds the job's time so far
 */
export function parseLoad(text: string, start: number, seconds: number): Sample[] {
  return text
    .split('\n')
    .map((line) => line.split(',').map(Number))
    .filter((r) => r.length >= 3 && r.every(Number.isFinite))
    .map(([time = 0, load = 0, busy = 0]) => ({
      t: must(time) - start / 1000,
      load,
      busy: Math.min(100, Math.max(0, must(busy))),
    }))
    .filter((p) => p.t >= -LOAD_MARGIN && p.t <= seconds + LOAD_MARGIN)
    .map((p) => ({ ...p, t: Math.max(0, p.t) }));
}

/** Options for build, each replaceable in a test. */
export type Io = {
  read?: (file: string) => string;
  glob?: (pattern: string) => string[];
  /** milliseconds */
  now?: number;
  /** an earlier run's record */
  download?: (runId: number, artifact: string) => string | null | Promise<string | null>;
  /** milliseconds, for the history's time limit */
  clock?: () => number;
  /** git in the checkout */
  git?: Git;
  /** the report's template */
  page?: string;
};

/** What build makes. */
export type Built = {
  /** the summary */
  markdown: string;
  /** the job's part of the pull request's comment */
  section: string;
  /** this run's record, null when there's nothing to keep */
  record: string | null;
  /** the report page, null without a run */
  report: string | null;
};

export async function build(env: Record<string, string | undefined>, gh: Gh, io: Io = {}): Promise<Built> {
  const read = io.read ?? ((f) => readFileSync(f, 'utf8'));
  const clock = io.clock ?? Date.now;
  const git = io.git ?? realGit;
  const now = io.now ?? clock();
  const job = env.JOB ?? '';
  if (!job) throw new Error('JOB is not set');
  const repo = env.GITHUB_REPOSITORY ?? '';
  const tests = readTests(env.JUNIT ?? '', read, io.glob);
  const optional = (file: string | undefined) => {
    if (!file) return null;
    try {
      return read(file);
    } catch {
      return null;
    }
  };
  // Without a notes or load input, what job-summary/note and
  // job-summary/sample-load left in RUNNER_TEMP, if they ran.
  const left = telemetryFiles(env);
  const notesText = optional(env.NOTES || left?.notes);
  const notes: [string, string][] =
    notesText !== null ? parseNotes(notesText) : env.NOTES ? [['Notes', `${env.NOTES} couldn't be read`]] : [];
  const settle = Number(env.SETTLE);

  let problem = '';
  let run: Run | null = null;
  let thisJob: Job | null = null;
  let past: PastRun[] = [];
  const results = env.MEASUREMENTS ? readMeasurements(env.MEASUREMENTS, read) : null;
  let measured: PastRun[] = [];
  // One time limit for reading the history and asking git about it.
  const until = clock() + HISTORY_MS;
  const found = await current(env, gh);
  if ('problem' in found) {
    problem = found.problem;
  } else {
    thisJob = found.jobs.find((j) => j.name === job) ?? null;
    if (!thisJob) {
      const names = found.jobs.map((j) => `"${j.name}"`).join(', ');
      problem = `no job named "${job}" in this attempt; it has ${names || 'none'}.`;
    } else {
      run = found.run;
      past = await history(repo, run, found.defaultBranch, job, HISTORY, gh, io.download, until, clock);
      // Measurements against main's runs of the named event, else this one. Own time limit, as the steps' may be
      // spent and a probe's job is short.
      if (results)
        measured = await history(
          repo,
          run,
          found.defaultBranch,
          job,
          HISTORY,
          gh,
          io.download,
          clock() + HISTORY_MS,
          clock,
          {
            event: env.MEASUREMENTS_HISTORY_EVENT || env.GITHUB_EVENT_NAME,
            branches: [found.defaultBranch],
          },
        );
    }
  }

  const base = env.REPORT_BASE || pagesBase(repo);
  const artifact = artifactName(job);
  const files = tests ? trackedFiles(git) : [];
  const titled = (tests ?? []).map((t) => ({ ...t, title: parts(t).title }));
  const located = locate(titled, new Set(), files, read);
  const commits = run
    ? [...past]
        .reverse()
        .map((p) => p.run)
        .concat(run)
        .map((r) => ({ sha: r.head_sha, branch: r.head_branch ?? '' }))
    : [];
  const changed = tests && run ? changedFiles(commits, git, until, clock) : [];
  const started = Date.parse(thisJob?.started_at ?? '');
  const loadText = optional(env.LOAD || left?.load);
  const model = buildModel({
    repo,
    workflow: env.GITHUB_WORKFLOW ?? '',
    job,
    noun: env.NOUN || 'test',
    now,
    run,
    current: thisJob,
    steps: thisJob ? stepRows(thisJob.steps ?? [], now) : [],
    problem,
    tests,
    past,
    located,
    changed,
    reportOf: (id) => reportUrl(base, id, artifact),
    notes,
    load: loadText && thisJob && Number.isFinite(started) ? parseLoad(loadText, started, jobSeconds(thisJob, now)) : [],
    settle: Number.isFinite(settle) && env.SETTLE ? settle : null,
    measurements: results && { results, past: measured },
  });
  // Snippets only for the tests worth reading, now that the model says which.
  const wanted = noteworthy(model);
  if (wanted.size && model.tests) {
    const snippets = locate(
      titled.filter((t) => wanted.has(t.name)),
      wanted,
      files,
      read,
    );
    for (const t of model.tests) t.code = snippets.get(t.name)?.code ?? t.code;
  }
  // Measurements only when the file held some: an unreadable one must not
  // put an empty run in their history.
  const kept = results?.measurements.length ? recorded(results) : undefined;
  // A fork's run isn't published (job-reports.yml), so it has no report to link.
  const fork = Boolean(run?.head_repository && run.head_repository.full_name !== repo);
  const link = run && base && !fork ? reportUrl(base, run.id, artifact) : '';
  return {
    markdown: render(model, link),
    section: section(model, link),
    record: tests || thisJob || kept ? record(job, tests, thisJob ? jobSeconds(thisJob, now) : null, kept) : null,
    report: run ? report(model, io.page) : null,
  };
}

const run = promisify(execFile);

/** gh, asynchronously so the calls for earlier runs can overlap (history.ts). */
async function realGh(args: string[]): Promise<string> {
  const { stdout } = await run('gh', args, { encoding: 'utf8', timeout: 20_000 });
  return stdout;
}

/**
 * Writes the summary and puts record, report and section in the output folder. Never throws; failure warns.
 */
export async function main(env: Record<string, string | undefined> = process.env, gh: Gh = realGh, io: Io = {}) {
  try {
    const built = await build(env, gh, io);
    summary(built.markdown);
    if (built.record || built.report) {
      const name = artifactName(env.JOB ?? '');
      const dir = path.join(env.RUNNER_TEMP || tmpdir(), 'job-summary', name);
      mkdirSync(dir, { recursive: true });
      if (built.record) writeFileSync(path.join(dir, 'record.json'), built.record);
      if (built.report) writeFileSync(path.join(dir, 'report.html'), built.report);
      writeFileSync(path.join(dir, 'section.md'), built.section);
      setOutput('dir', dir);
      setOutput('artifact', name);
    }
  } catch (error) {
    console.log(`::warning::job-summary: ${error instanceof Error ? error.message : String(error)}`);
  }
}

if (isMain(import.meta.url)) await main();
