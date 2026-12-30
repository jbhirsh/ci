import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  artifactName,
  CONCURRENCY,
  current,
  downloadRecord,
  history,
  parseRecord,
  pastJob,
  pastRuns,
} from './history.ts';
import type { Gh } from './history.ts';
import type { Run } from './runs.ts';

const env = { GITHUB_REPOSITORY: 'jbhirsh/sift', GITHUB_RUN_ID: '42', GITHUB_RUN_ATTEMPT: '' };

/**
 * A run as the Actions API gives it.
 */
const run = (id: number, branch: string | null, created: string): Run => ({
  id,
  run_number: id,
  html_url: `https://github.com/jbhirsh/sift/actions/runs/${id}`,
  head_branch: branch,
  head_sha: 'abc',
  created_at: created,
  workflow_id: 7,
});

/**
 * A fake gh answering API paths from a table, throwing for any other.
 */
const fakeGh =
  (answers: Record<string, unknown>, calls: string[][] = []): Gh =>
  (args) => {
    calls.push(args);
    const key = args[0] === 'api' ? args[1] : args.join(' ');
    if (!(key in answers)) throw new Error(`HTTP 404: ${key}`);
    return JSON.stringify(answers[key]);
  };

describe('artifactName', () => {
  it("is the job's name made safe for an artifact", async () => {
    expect(artifactName('E2E Tests (Maestro)')).toBe('job-summary-e2e-tests-maestro');
    expect(artifactName('Against sift')).toBe('job-summary-against-sift');
    expect(artifactName('!!!')).toBe('job-summary-job');
  });
});

describe('current', () => {
  it("reads this attempt's jobs, the run and the default branch, attempt 1 by default", async () => {
    const calls: string[][] = [];
    const gh = fakeGh(
      {
        'repos/jbhirsh/sift/actions/runs/42/attempts/1/jobs?per_page=100': {
          jobs: [{ name: 'Build' }],
        },
        'repos/jbhirsh/sift/actions/runs/42': run(42, 'pr', '2026-10-29T10:00:00Z'),
        'repos/jbhirsh/sift': { default_branch: 'main' },
      },
      calls,
    );
    expect(await current(env, gh)).toEqual({
      run: run(42, 'pr', '2026-10-29T10:00:00Z'),
      defaultBranch: 'main',
      jobs: [{ name: 'Build' }],
    });
    expect(calls[0][1]).toContain('/attempts/1/');
  });

  it("names the API's error when it refuses, and says when the run can't be read", async () => {
    expect(
      await current(env, () => {
        throw new Error('gh: Resource not accessible by integration (HTTP 403)\nmore');
      }),
    ).toEqual({
      problem:
        "the run's jobs couldn't be read (gh: Resource not accessible by integration (HTTP 403)); the job needs actions: read.",
    });
    expect(
      await current(env, () => {
        throw 'odd';
      }),
    ).toEqual({ problem: "the run's jobs couldn't be read (odd); the job needs actions: read." });
    const noRun = fakeGh({
      'repos/jbhirsh/sift/actions/runs/42/attempts/2/jobs?per_page=100': { jobs: [] },
    });
    expect(await current(env, () => '{}')).toEqual({
      problem: "the run's jobs couldn't be read (no jobs in the answer); the job needs actions: read.",
    });
    expect(await current({ ...env, GITHUB_RUN_ATTEMPT: '2' }, noRun)).toEqual({
      problem: "this run couldn't be read.",
    });
  });

  it("leaves the default branch empty when the repository can't be read", async () => {
    const gh = fakeGh({
      'repos/jbhirsh/sift/actions/runs/42/attempts/1/jobs?per_page=100': { jobs: [] },
      'repos/jbhirsh/sift/actions/runs/42': run(42, 'pr', '2026-10-29T10:00:00Z'),
    });
    expect(await current(env, gh)).toMatchObject({ defaultBranch: '' });
  });
});

describe('pastRuns', () => {
  const runs = (branch: string) =>
    `repos/o/r/actions/workflows/7/runs?branch=${branch}&status=completed&created=%3C2026-10-29T10%3A00%3A00Z&per_page=2`;

  it("merges this branch's earlier runs and the default branch's, newest first", async () => {
    const gh = fakeGh({
      [runs('feat%2Fx')]: {
        workflow_runs: [
          run(43, 'feat/x', '2026-10-29T11:00:00Z'),
          {
            ...run(39, 'feat/x', '2026-10-29T07:00:00Z'),
            head_repository: { full_name: 'fork/r' },
          },
          { ...run(38, 'feat/x', '2026-10-29T06:00:00Z'), head_repository: { full_name: 'o/r' } },
          run(42, 'feat/x', '2026-10-29T10:00:00Z'),
          run(40, 'feat/x', '2026-10-29T08:00:00Z'),
        ],
      },
      [runs('main')]: {
        workflow_runs: [run(41, 'main', '2026-10-29T09:00:00Z'), run(30, 'main', '2026-10-28T09:00:00Z')],
      },
    });
    expect(
      (await pastRuns('o/r', run(42, 'feat/x', '2026-10-29T10:00:00Z'), 'main', { count: 2, gh })).map((r) => r.id),
    ).toEqual([41, 40]);
  });

  it('asks once when the run is on the default branch, and skips a page that fails', async () => {
    const calls: string[][] = [];
    expect(
      (await pastRuns('o/r', run(42, null, ''), 'main', { count: 2, gh: fakeGh({}, calls) })).concat(
        await pastRuns('o/r', run(42, 'main', ''), 'main', { count: 2, gh: fakeGh({}, calls) }),
      ),
    ).toEqual([]);
    expect(calls).toHaveLength(2);
  });
});

describe('pastJob', () => {
  it('finds the job by name, finished, in the run', async () => {
    const gh = fakeGh({
      'repos/o/r/actions/runs/9/jobs?per_page=100': {
        jobs: [
          { name: 'E2E', completed_at: null },
          { name: 'E2E', completed_at: '2026-10-29T09:00:00Z', conclusion: 'skipped' },
          { name: 'E2E', completed_at: '2026-10-29T10:00:00Z' },
        ],
      },
    });
    expect(await pastJob('o/r', run(9, 'main', ''), 'E2E', gh)).toEqual({
      name: 'E2E',
      completed_at: '2026-10-29T10:00:00Z',
    });
    expect(await pastJob('o/r', run(9, 'main', ''), 'Other', gh)).toBeNull();
    expect(await pastJob('o/r', run(8, 'main', ''), 'E2E', gh)).toBeNull();
  });
});

describe('parseRecord', () => {
  it("reads a record's tests, leaving out any it can't trust", async () => {
    expect(
      parseRecord(
        JSON.stringify({
          version: 1,
          tests: [
            { name: 'A', seconds: 3, result: 'passed', extra: 1 },
            { name: 'B', seconds: '3', result: 'passed' },
            { name: 'C', seconds: 3, result: 'exploded' },
            null,
            { name: 'D', seconds: 0, result: 'passed on re-run' },
          ],
        }),
      ),
    ).toEqual({
      tests: [
        { name: 'A', seconds: 3, result: 'passed' },
        { name: 'D', seconds: 0, result: 'passed on re-run' },
      ],
      seconds: null,
    });
  });

  it("reads the job's time, with or without tests", async () => {
    expect(parseRecord('{"seconds": 90, "tests": null}')).toEqual({ tests: null, seconds: 90 });
    expect(parseRecord('{"seconds": 90, "tests": []}')).toEqual({ tests: [], seconds: 90 });
    expect(parseRecord('{"seconds": -1, "tests": []}')).toEqual({ tests: [], seconds: null });
  });

  it("is null for what isn't a record", async () => {
    expect(parseRecord('not json')).toBeNull();
    expect(parseRecord('null')).toBeNull();
    expect(parseRecord('{"tests": "no"}')).toBeNull();
  });
});

describe('downloadRecord', () => {
  it('downloads the artifact with gh and reads its JSON', async () => {
    const calls: string[][] = [];
    const text = await downloadRecord(
      (args) => {
        calls.push(args);
        const dir = args[args.indexOf('--dir') + 1];
        mkdirSync(dir, { recursive: true });
        writeFileSync(path.join(dir, 'job-summary-e2e.json'), '{"tests":[]}');
        return '';
      },
      'o/r',
      9,
      'job-summary-e2e',
    );
    expect(text).toBe('{"tests":[]}');
    expect(calls[0].slice(0, 7)).toEqual(['run', 'download', '9', '--repo', 'o/r', '--name', 'job-summary-e2e']);
  });

  it('is null when the download fails or holds no JSON', async () => {
    const fail = () => {
      throw new Error('no artifact');
    };
    expect(await downloadRecord(fail, 'o/r', 9, 'x')).toBeNull();
    expect(await downloadRecord(() => '', 'o/r', 9, 'x')).toBeNull();
  });
});

describe('history', () => {
  const now = run(4, 'main', '2026-10-29T10:00:00Z');
  const gh = fakeGh({
    'repos/o/r/actions/workflows/7/runs?branch=main&status=completed&created=%3C2026-10-29T10%3A00%3A00Z&per_page=3': {
      workflow_runs: [
        run(3, 'main', '2026-10-29T09:00:00Z'),
        run(2, 'main', '2026-10-29T08:00:00Z'),
        run(1, 'main', '2026-10-29T07:00:00Z'),
      ],
    },
    'repos/o/r/actions/runs/3/jobs?per_page=100': {
      jobs: [{ name: 'E2E', completed_at: '2026-10-29T09:20:00Z' }],
    },
    'repos/o/r/actions/runs/2/jobs?per_page=100': { jobs: [{ name: 'Lint', completed_at: 'x' }] },
    'repos/o/r/actions/runs/1/jobs?per_page=100': {
      jobs: [{ name: 'E2E', completed_at: '2026-10-29T07:20:00Z' }],
    },
  });

  it("gives each earlier run with the job its job and record's tests, skipping runs without it", async () => {
    const asked: [number, string][] = [];
    const past = await history('o/r', now, 'main', 'E2E', {
      count: 3,
      gh,
      record: (id, artifact) => {
        asked.push([id, artifact]);
        return id === 3 ? '{"seconds":70,"tests":[{"name":"T","seconds":1,"result":"passed"}]}' : null;
      },
    });
    expect(past.map((p) => [p.run.id, p.tests, p.seconds])).toEqual([
      [3, [{ name: 'T', seconds: 1, result: 'passed' }], 70],
      [1, null, null],
    ]);
    expect(asked).toEqual([
      [3, 'job-summary-e2e'],
      [1, 'job-summary-e2e'],
    ]);
  });

  it('downloads the records with gh by default', async () => {
    const past = await history('o/r', now, 'main', 'E2E', { count: 3, gh });
    expect(past.map((p) => p.tests)).toEqual([null, null]);
  });

  it("asks about the earlier runs together, never more than CONCURRENCY at once, and keeps the runs' order", async () => {
    const count = CONCURRENCY + 3;
    const runs = Array.from({ length: count }, (_, n) =>
      run(100 - n, 'main', `2026-10-29T${String(20 - n).padStart(2, '0')}:00:00Z`),
    );
    const list = `repos/o/r/actions/workflows/7/runs?branch=main&status=completed&created=%3C2026-10-29T21%3A00%3A00Z&per_page=${count}`;
    let asked = 0;
    let inFlight = 0;
    let most = 0;
    const waiting: (() => void)[] = [];
    const slow: Gh = async (args) => {
      if (args[1] === list) return JSON.stringify({ workflow_runs: runs });
      inFlight++;
      most = Math.max(most, inFlight);
      // wave one answers only once all asked: a lone request would wait forever
      if (++asked <= CONCURRENCY) {
        await new Promise<void>((go) => {
          waiting.push(go);
          if (waiting.length === CONCURRENCY) while (waiting.length) waiting.shift()?.();
        });
      }
      inFlight--;
      const id = Number(args[1].match(/runs\/(\d+)\/jobs/)?.[1]);
      return JSON.stringify({ jobs: [{ name: 'E2E', completed_at: `done ${id}` }] });
    };
    const late = run(500, 'main', '2026-10-29T21:00:00Z');
    const past = await history('o/r', late, 'main', 'E2E', { count, gh: slow, record: () => null });
    expect(past.map((p) => p.run.id)).toEqual(runs.map((r) => r.id));
    expect(most).toBe(CONCURRENCY);
  });

  it('stops looking once its time is up, keeping what it read', async () => {
    let t = 0;
    const clock = () => (t += 1000);
    const past = await history('o/r', now, 'main', 'E2E', { count: 3, gh, record: () => null, until: 1500, clock });
    expect(past.map((p) => p.run.id)).toEqual([3]);
  });
});

describe("measurements' history", () => {
  it("reads only the branches and event it's given", async () => {
    const calls: string[][] = [];
    const gh = fakeGh(
      {
        'repos/o/r/actions/workflows/7/runs?branch=main&event=deployment_status&status=completed&created=%3C2026-10-29T10%3A00%3A00Z&per_page=2':
          { workflow_runs: [run(41, 'main', '2026-10-29T09:00:00Z')] },
      },
      calls,
    );
    const only = { event: 'deployment_status', branches: ['main'] };
    expect(
      (await pastRuns('o/r', run(42, 'feat', '2026-10-29T10:00:00Z'), 'main', { count: 2, gh, only })).map((r) => r.id),
    ).toEqual([41]);
    expect(calls).toHaveLength(1);
  });

  it("keeps a version 3 record's measurements, and reads a version 2 record as before", async () => {
    const values = [{ name: 'games', phase: 'total', start: 'warm', ms: 34.1 }];
    expect(
      parseRecord(
        JSON.stringify({
          version: 3,
          seconds: 70,
          tests: null,
          measurements: { environment: 'production', values },
        }),
      ),
    ).toEqual({ tests: null, seconds: 70, measurements: { environment: 'production', values } });
    expect(parseRecord('{"version":2,"seconds":70,"tests":null}')).toEqual({
      tests: null,
      seconds: 70,
    });
    // Measurements alone are enough to read.
    expect(parseRecord(JSON.stringify({ measurements: { values } }))).toEqual({
      tests: null,
      seconds: null,
      measurements: { environment: '', values },
    });
  });

  it('gives each earlier run its measurements, only when its record kept some', async () => {
    const gh = fakeGh({
      'repos/o/r/actions/workflows/7/runs?branch=main&event=push&status=completed&created=%3C2026-10-29T10%3A00%3A00Z&per_page=3':
        {
          workflow_runs: [run(3, 'main', '2026-10-29T09:00:00Z'), run(1, 'main', '2026-10-29T07:00:00Z')],
        },
      'repos/o/r/actions/runs/3/jobs?per_page=100': { jobs: [{ name: 'P', completed_at: 'x' }] },
      'repos/o/r/actions/runs/1/jobs?per_page=100': { jobs: [{ name: 'P', completed_at: 'x' }] },
    });
    const past = await history('o/r', run(4, 'feat', '2026-10-29T10:00:00Z'), 'main', 'P', {
      count: 3,
      gh,
      record: (id) =>
        id === 3 ? '{"seconds":5,"measurements":{"environment":"production","values":[]}}' : '{"seconds":5}',
      until: Infinity,
      clock: Date.now,
      only: { event: 'push', branches: ['main'] },
    });
    expect(past.map((p) => p.measurements)).toEqual([{ environment: 'production', values: [] }, undefined]);
    expect('measurements' in past[1]).toBe(false);
  });
});
