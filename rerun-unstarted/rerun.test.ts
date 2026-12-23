import { chmodSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { gh, rerun, RERUNS, UNSTARTED, type Call } from './rerun.ts';

const ENV = {
  GITHUB_REPOSITORY: 'o/r',
  RUN_ID: '7',
  RUN_ATTEMPT: '1',
  WORKFLOW_ID: '3',
  BRANCH: 'claude/a b',
  EVENT: 'pull_request',
  APP_TOKEN: 'app',
};

interface Fake {
  jobs: { id: number; name: string; conclusion: string | null; steps: number }[];
  notes?: Record<number, string>;
  newer?: { id: number; status: string }[];
}

function fake({ jobs, notes = {}, newer = [] }: Fake) {
  const posts: { path: string; token?: string }[] = [];
  const reads: string[] = [];
  const call: Call = (args, token) => {
    if (args.includes('POST')) {
      posts.push({ path: args.at(-1) ?? '', token });
      return '';
    }
    const path = args.find((a) => a.startsWith('repos/')) ?? '';
    reads.push(path);
    if (path.includes('/jobs?')) return jobs.map((j) => JSON.stringify(j)).join('\n') + '\n';
    if (path.includes('/check-runs/')) return `${notes[Number(path.split('/')[4])] ?? ''}\n`;
    return [...newer, { id: 7, status: 'completed' }].map((r) => JSON.stringify(r)).join('\n');
  };
  return { call, posts, reads };
}

const NEVER = `The job ${UNSTARTED} of type hosted even after multiple attempts`;
const lost = { id: 1, name: 'E2E', conclusion: 'cancelled', steps: 0 };
const passed = { id: 2, name: 'Lint', conclusion: 'success', steps: 5 };
const skipped = { id: 3, name: 'Audit', conclusion: 'skipped', steps: 0 };

describe('rerun', () => {
  it('runs again with the app token when every unpassed job was never started', () => {
    const { call, posts, reads } = fake({ jobs: [lost, passed, skipped], notes: { 1: NEVER } });
    expect(rerun(ENV, call)).toBe('GitHub never started E2E: running again.');
    expect(posts).toEqual([{ path: 'repos/o/r/actions/runs/7/rerun-failed-jobs', token: 'app' }]);
    expect(reads).toContain('repos/o/r/actions/workflows/3/runs?branch=claude%2Fa%20b&event=pull_request&per_page=20');
  });

  it.each([
    ['a job that ran and failed', { id: 4, name: 'Jest', conclusion: 'failure', steps: 4 }, ''],
    ['a job cancelled for another reason', { id: 4, name: 'Jest', conclusion: 'cancelled', steps: 0 }, 'Canceled'],
    ['a job cancelled mid-run', { id: 4, name: 'Jest', conclusion: 'cancelled', steps: 2 }, NEVER],
  ])('leaves a run with %s', (_, other, note) => {
    const { call, posts } = fake({ jobs: [lost, other], notes: { 1: NEVER, 4: note } });
    expect(rerun(ENV, call)).toContain('Not run again: Jest');
    expect(posts).toEqual([]);
  });

  it('says a job with no conclusion has none', () => {
    const { call } = fake({ jobs: [{ id: 4, name: 'Jest', conclusion: null, steps: 2 }] });
    expect(rerun(ENV, call)).toContain('Jest (no conclusion)');
  });

  it('runs a third attempt again, and leaves the fourth without reading anything', () => {
    const third = fake({ jobs: [lost], notes: { 1: NEVER } });
    expect(rerun({ ...ENV, RUN_ATTEMPT: '3' }, third.call)).toContain('running again');
    const { call, posts, reads } = fake({ jobs: [lost], notes: { 1: NEVER } });
    expect(rerun({ ...ENV, RUN_ATTEMPT: '4' }, call)).toContain('attempt 4');
    expect(rerun({ ...ENV, RUN_ATTEMPT: undefined }, call)).toContain('attempt ?');
    expect([posts, reads]).toEqual([[], []]);
  });

  it('leaves a run that passed', () => {
    const { call, posts } = fake({ jobs: [passed, skipped] });
    expect(rerun(ENV, call)).toContain('every job passed');
    expect(posts).toEqual([]);
  });

  it.each([
    ['pull_request', 'completed', 'run 8 is newer'],
    ['push', 'in_progress', 'run 8 is newer'],
    ['push', 'completed', 'running again'],
  ])('with a newer %s run that is %s: %s', (event, status, said) => {
    const { call } = fake({ jobs: [lost], notes: { 1: NEVER }, newer: [{ id: 8, status }] });
    expect(rerun({ ...ENV, EVENT: event }, call)).toContain(said);
  });
});

describe('gh', () => {
  it('runs as the job, or with the token it is given and the rest of the environment', () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'rerun-'));
    const stub = path.join(dir, 'gh');
    writeFileSync(stub, '#!/bin/sh\necho "$GH_TOKEN $KEPT $1"\n');
    chmodSync(stub, 0o755);
    vi.stubEnv('PATH', `${dir}:${process.env.PATH ?? ''}`);
    vi.stubEnv('GH_TOKEN', 'job');
    vi.stubEnv('KEPT', 'kept');
    try {
      expect(gh(['api'])).toBe('job kept api\n');
      expect(gh(['api'], 'app')).toBe('app kept api\n');
    } finally {
      vi.unstubAllEnvs();
    }
  });
});

describe('the workflow', () => {
  it('runs for attempts it may run again that failed or were cancelled', () => {
    const yml = readFileSync(new URL('../.github/workflows/rerun-unstarted.yml', import.meta.url), 'utf8');
    expect(yml).toContain(`github.event.workflow_run.run_attempt <= ${String(RERUNS)}`);
    expect(yml).toContain('contains(fromJSON(\'["failure", "cancelled"]\'), github.event.workflow_run.conclusion)');
  });
});
