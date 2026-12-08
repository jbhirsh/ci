// The edges of history.ts that history.test.ts leaves open: which earlier runs
// count, what a record must hold to be trusted, and what a download leaves.

import { mkdirSync, readdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { downloadRecord, history, parseRecord, pastJob, pastRuns } from './history.ts';
import type { Gh, Run } from './history.ts';

const run = (
  id: number,
  branch: string | null,
  created: string,
  extra: Partial<Run> = {},
): Run => ({
  id,
  run_number: id,
  html_url: `https://github.com/o/r/actions/runs/${id}`,
  head_branch: branch,
  head_sha: 'abc',
  created_at: created,
  workflow_id: 7,
  ...extra,
});

const fakeGh =
  (answers: Record<string, unknown>): Gh =>
  (args) => {
    const key = args[0] === 'api' ? args[1] : args.join(' ');
    if (!(key in answers)) throw new Error(`HTTP 404: ${key}`);
    return JSON.stringify(answers[key]);
  };

describe('pastRuns', () => {
  const list = (branch: string, count: number) =>
    `repos/o/r/actions/workflows/7/runs?branch=${branch}&status=completed&created=%3C2026-10-29T10%3A00%3A00Z&per_page=${count}`;
  const now = run(42, 'main', '2026-10-29T10:00:00Z');

  it("leaves out a fork's runs, keeping this repository's and those that say nothing", async () => {
    const gh = fakeGh({
      [list('main', 9)]: {
        workflow_runs: [
          run(1, 'main', '2026-10-29T01:00:00Z', { head_repository: { full_name: 'fork/r' } }),
          run(2, 'main', '2026-10-29T02:00:00Z', { head_repository: { full_name: 'o/r' } }),
          run(3, 'main', '2026-10-29T03:00:00Z'),
        ],
      },
    });
    expect((await pastRuns('o/r', now, 'main', 9, gh)).map((r) => r.id)).toEqual([3, 2]);
  });

  it('leaves out this run, and any that began as it did', async () => {
    const gh = fakeGh({
      [list('main', 9)]: {
        workflow_runs: [
          run(42, 'main', '2026-10-29T09:00:00Z'),
          run(41, 'main', '2026-10-29T10:00:00Z'),
          run(40, 'main', '2026-10-29T09:30:00Z'),
        ],
      },
    });
    expect((await pastRuns('o/r', now, 'main', 9, gh)).map((r) => r.id)).toEqual([40]);
  });

  it('takes a page with no runs in it for none', async () => {
    expect(await pastRuns('o/r', now, 'main', 9, fakeGh({ [list('main', 9)]: {} }))).toEqual([]);
  });
});

describe('pastJob', () => {
  it('is null for an answer with no jobs in it', async () => {
    expect(
      await pastJob(
        'o/r',
        now(),
        'E2E',
        fakeGh({ 'repos/o/r/actions/runs/3/jobs?per_page=100': {} }),
      ),
    ).toBeNull();
  });
  function now() {
    return run(3, 'main', '2026-10-29T09:00:00Z');
  }
});

describe('parseRecord', () => {
  it('takes the job’s time only as a number, zero included', () => {
    expect(parseRecord('{"seconds":"90","tests":[]}')).toEqual({ tests: [], seconds: null });
    expect(parseRecord('{"seconds":0,"tests":[]}')).toEqual({ tests: [], seconds: 0 });
  });

  it('leaves out a test with no name, or with a name that is not text', () => {
    const tests = [
      { seconds: 1, result: 'passed' },
      { name: 5, seconds: 1, result: 'passed' },
      { name: 'ok', seconds: 1, result: 'passed' },
    ];
    expect(parseRecord(JSON.stringify({ tests }))?.tests).toEqual([
      { name: 'ok', seconds: 1, result: 'passed' },
    ]);
  });
});

describe('downloadRecord', () => {
  it('leaves nothing of its download behind', async () => {
    const left = () => readdirSync(tmpdir()).filter((n) => n.startsWith('job-summary-'));
    const before = left().length;
    const write: Gh = (args) => {
      const dir = args[args.indexOf('--dir') + 1];
      mkdirSync(path.join(dir, 'nested'), { recursive: true });
      writeFileSync(path.join(dir, 'nested', 'x.txt'), 'x');
      writeFileSync(path.join(dir, 'r.json'), '{}');
      return '';
    };
    expect(await downloadRecord(write, 'o/r', 9, 'x')).toBe('{}');
    expect(await downloadRecord(() => '', 'o/r', 9, 'x')).toBeNull();
    expect(
      await downloadRecord(
        () => {
          throw new Error('no');
        },
        'o/r',
        9,
        'x',
      ),
    ).toBeNull();
    expect(left().length).toBe(before);
  });
});

describe('history', () => {
  const now = run(4, 'main', '2026-10-29T10:00:00Z');
  const answers = {
    'repos/o/r/actions/workflows/7/runs?branch=main&status=completed&created=%3C2026-10-29T10%3A00%3A00Z&per_page=3':
      { workflow_runs: [run(3, 'main', '2026-10-29T09:00:00Z')] },
    'repos/o/r/actions/runs/3/jobs?per_page=100': {
      jobs: [{ name: 'E2E', completed_at: '2026-10-29T09:20:00Z' }],
    },
  };

  it("downloads a run's record with gh by default, and reads it", async () => {
    const gh: Gh = (args) => {
      if (args[0] === 'run') {
        const dir = args[args.indexOf('--dir') + 1];
        mkdirSync(dir, { recursive: true });
        writeFileSync(
          path.join(dir, 'job-summary-e2e.json'),
          '{"seconds":70,"tests":[{"name":"T","seconds":1,"result":"passed"}]}',
        );
        return '';
      }
      return fakeGh(answers)(args);
    };
    const [past] = await history('o/r', now, 'main', 'E2E', 3, gh);
    expect(past).toMatchObject({
      recorded: true,
      seconds: 70,
      tests: [{ name: 'T', seconds: 1, result: 'passed' }],
    });
  });

  it('says whether a run’s record could be read', async () => {
    const gh = fakeGh(answers);
    const recorded = async (text: string | null) =>
      (await history('o/r', now, 'main', 'E2E', 3, gh, () => text))[0].recorded;
    expect(await recorded(null)).toBe(false);
    expect(await recorded('not json')).toBe(false);
    expect(await recorded('{"seconds":5}')).toBe(true);
  });

  it('still looks when its time is up only after the clock passes it', async () => {
    const gh = fakeGh(answers);
    const read = async (clock: number) =>
      (
        await history(
          'o/r',
          now,
          'main',
          'E2E',
          3,
          gh,
          () => null,
          1000,
          () => clock,
        )
      ).length;
    expect(await read(1000)).toBe(1);
    expect(await read(1001)).toBe(0);
  });
});
