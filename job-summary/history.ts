// This job's recent history for summary.ts, from the Actions API: last
// completed runs on this and the default branch. A failed call drops that part,
// not the summary.

import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { parseRecorded } from './measures.ts';
import type { TestCase } from './junit.ts';
import type { Recorded } from './measures.ts';

/** `gh` with these arguments: its answer, or a promise of it (the real one is asynchronous so calls can overlap). */
export type Gh = (args: string[]) => string | Promise<string>;

/** Concurrent calls for earlier runs: the secondary rate limit is the ceiling, and a limited call fails at once. */
export const CONCURRENCY = 9;

/** A job's step, as the Actions API gives it. */
export type Step = {
  name: string;
  conclusion: string | null;
  started_at: string | null;
  completed_at: string | null;
};

/** A job, as the Actions API gives it. */
export type Job = {
  name: string;
  conclusion: string | null;
  started_at: string | null;
  completed_at: string | null;
  html_url?: string;
  steps?: Step[];
};

/** A workflow run, as the Actions API gives it. */
export type Run = {
  id: number;
  run_number: number;
  html_url: string;
  head_branch: string | null;
  head_sha: string;
  created_at: string;
  workflow_id?: number;
  /** where its commit came from: a fork's, for a fork's pull request */
  head_repository?: { full_name: string } | null;
};

/** A test as a run's record keeps it. */
export type RecordTest = Pick<TestCase, 'name' | 'seconds' | 'result'>;

/** One earlier run of the job. */
export type PastRun = {
  run: Run;
  job: Job;
  /** null when its record couldn't be read (older than the tool, expired, or not uploaded) */
  tests: RecordTest[] | null;
  /** whether the run left a record, and so a report */
  recorded: boolean;
  /**
   * the job's time when its summary was written, from its record: the same span as this run's (null
   * without one)
   */
  seconds: number | null;
  /** its measurements, from its record, only when it kept some */
  measurements?: Recorded;
};

/** What a run's record holds: measurements only when it kept some. */
export type RunRecord = {
  tests: PastRun['tests'];
  seconds: number | null;
  measurements?: Recorded;
};

/** Which earlier runs to read, instead of this and the default branch, of any event: for measurements. */
export type Only = {
  /** the runs' event ("deployment_status") */
  event?: string;
  branches?: string[];
};

/**
 * The artifact a run's record of its tests goes in: one per job, by name.
 */
export function artifactName(job: string) {
  const slug = job
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '');
  return `job-summary-${slug || 'job'}`;
}

/**
 * JSON from gh, or null when the call or the parse fails.
 */
async function api<T>(gh: Gh, args: string[]): Promise<T | null> {
  try {
    return JSON.parse(await gh(['api', ...args]));
  } catch {
    return null;
  }
}

/**
 * The run this is in, the repository's default branch and this attempt's
 * jobs, or why they couldn't be read.
 */
export async function current(
  env: Record<string, string | undefined>,
  gh: Gh,
): Promise<{ run: Run; defaultBranch: string; jobs: Job[] } | { problem: string }> {
  const repo = env.GITHUB_REPOSITORY;
  const attempt = env.GITHUB_RUN_ATTEMPT || '1';
  // the three lookups are independent, so they overlap
  const jobsAnswer = (async () =>
    JSON.parse(
      await gh(['api', `repos/${repo}/actions/runs/${env.GITHUB_RUN_ID}/attempts/${attempt}/jobs?per_page=100`]),
    ).jobs)();
  const runAnswer = api<Run>(gh, [`repos/${repo}/actions/runs/${env.GITHUB_RUN_ID}`]);
  const repositoryAnswer = api<{ default_branch?: string }>(gh, [`repos/${repo}`]);
  let jobs;
  try {
    jobs = await jobsAnswer;
    if (!Array.isArray(jobs)) throw new Error('no jobs in the answer');
  } catch (error) {
    const reason = error instanceof Error ? error.message.split('\n')[0] : String(error);
    return { problem: `the run's jobs couldn't be read (${reason}); the job needs actions: read.` };
  }
  const run = await runAnswer;
  const repository = await repositoryAnswer;
  if (!run) return { problem: "this run couldn't be read." };
  return { run, defaultBranch: repository?.default_branch ?? '', jobs };
}

/**
 * The last completed runs on this and the default branch from before this one, newest first. Forks' runs are left
 * out, as a fork's `main` shares the name.
 */
export async function pastRuns(
  repo: string,
  run: Run,
  defaultBranch: string,
  count: number,
  gh: Gh,
  only: Only = {},
): Promise<Run[]> {
  const named = (b: string | null): b is string => Boolean(b);
  const branches = [...new Set((only.branches ?? [run.head_branch, defaultBranch]).filter(named))];
  const event = only.event ? `&event=${encodeURIComponent(only.event)}` : '';
  const found: Map<number, Run> = new Map();
  // one lookup for each branch, together; read in the branches' order
  const pages = await Promise.all(
    branches.map((branch) =>
      api<{ workflow_runs?: Run[] }>(gh, [
        `repos/${repo}/actions/workflows/${run.workflow_id}/runs?branch=${encodeURIComponent(branch)}${event}&status=completed&created=${encodeURIComponent(`<${run.created_at}`)}&per_page=${count}`,
      ]),
    ),
  );
  for (const page of pages) {
    for (const r of page?.workflow_runs ?? []) {
      const fork = r.head_repository && r.head_repository.full_name !== repo;
      if (!fork && r.id !== run.id && Date.parse(r.created_at) < Date.parse(run.created_at)) {
        found.set(r.id, r);
      }
    }
  }
  return [...found.values()].sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at)).slice(0, count);
}

/**
 * The job, by name, in an earlier run's latest attempt, unless it was skipped.
 */
export async function pastJob(repo: string, run: Run, name: string, gh: Gh): Promise<Job | null> {
  const data = await api<{ jobs?: Job[] }>(gh, [`repos/${repo}/actions/runs/${run.id}/jobs?per_page=100`]);
  return data?.jobs?.find((j) => j.name === name && j.completed_at && j.conclusion !== 'skipped') ?? null;
}

/**
 * A run record's tests, job time and measurements, or null if unreadable.
 *
 * @param text the record's JSON
 */
export function parseRecord(text: string): RunRecord | null {
  try {
    const data: unknown = JSON.parse(text);
    if (typeof data !== 'object' || data === null) return null;
    const seconds = 'seconds' in data && typeof data.seconds === 'number' && data.seconds >= 0 ? data.seconds : null;
    const measurements = 'measurements' in data ? parseRecorded(data.measurements) : null;
    const kept = measurements ? { measurements } : {};
    if (!('tests' in data) || !Array.isArray(data.tests)) {
      return seconds === null && !measurements ? null : { tests: null, seconds, ...kept };
    }
    const tests = data.tests
      .filter(
        (t) =>
          typeof t === 'object' &&
          t !== null &&
          typeof t.name === 'string' &&
          typeof t.seconds === 'number' &&
          ['passed', 'failed', 'skipped', 'passed on re-run'].includes(t.result),
      )
      .map((t) => ({ name: t.name, seconds: t.seconds, result: t.result }));
    return { tests, seconds, ...kept };
  } catch {
    return null;
  }
}

/**
 * Downloads a run's record with gh, returning its JSON, or null.
 */
export async function downloadRecord(gh: Gh, repo: string, runId: number, name: string): Promise<string | null> {
  const dir = mkdtempSync(path.join(tmpdir(), 'job-summary-'));
  try {
    await gh(['run', 'download', String(runId), '--repo', repo, '--name', name, '--dir', dir]);
    const file = readdirSync(dir).find((f) => f.endsWith('.json'));
    return file ? readFileSync(path.join(dir, file), 'utf8') : null;
  } catch {
    return null;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

// Probe measurements have their own history (the `only` option): main's runs of one event, this run's or
// `measurements-history-event`'s. Otherwise BoardGames' scheduled runs would crowd out its deployment_status
// probe.

/**
 * The last `count` completed runs with tests where readable. Stops after `until`, so a slow API can't overrun.
 *
 * @param repo
 * @param run
 * @param defaultBranch
 * @param name the job's name
 * @param count
 * @param gh
 * @param record
 * @param until milliseconds
 * @param clock
 * @param only which runs, instead of the default
 */
export async function history(
  repo: string,
  run: Run,
  defaultBranch: string,
  name: string,
  count: number,
  gh: Gh,
  record?: (runId: number, artifact: string) => string | null | Promise<string | null>,
  until: number = Infinity,
  clock: () => number = Date.now,
  only: Only = {},
): Promise<PastRun[]> {
  const read = record ?? ((id, artifact) => downloadRecord(gh, repo, id, artifact));
  const runs = await pastRuns(repo, run, defaultBranch, count, gh, only);
  // Each run's lookups go alongside others', CONCURRENCY at once, in order. Once time is up no later run
  // starts; what was read is kept.
  let next = 0;
  const found: (PastRun | null)[] = runs.map(() => null);
  const worker = async () => {
    while (next < runs.length) {
      const n = next++;
      if (clock() > until) return;
      const r = runs[n];
      const job = await pastJob(repo, r, name, gh);
      if (!job) continue;
      const text = await read(r.id, artifactName(name));
      const kept = text === null ? null : parseRecord(text);
      found[n] = {
        run: r,
        job,
        tests: kept?.tests ?? null,
        recorded: kept !== null,
        seconds: kept?.seconds ?? null,
        ...(kept?.measurements ? { measurements: kept.measurements } : {}),
      };
    }
  };
  await Promise.all(Array.from({ length: Math.min(CONCURRENCY, runs.length) }, worker));
  const past = found.filter((p): p is PastRun => p !== null);
  return past;
}
