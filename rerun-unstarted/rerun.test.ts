import { chmodSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { gh, rerun, RERUNS, sweep, UNSTARTED, WATCHED, type Call } from './rerun.ts';
import { parse } from 'yaml';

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
  const tokens: { path: string; token?: string }[] = [];
  const call: Call = (args, token) => {
    if (args.includes('POST')) {
      posts.push({ path: args.at(-1) ?? '', token });
      return '';
    }
    const path = args.find((a) => a.startsWith('repos/')) ?? '';
    reads.push(path);
    tokens.push({ path, token });
    if (path.includes('/jobs?')) return jobs.map((j) => JSON.stringify(j)).join('\n') + '\n';
    if (path.includes('/check-runs/')) return `${notes[Number(path.split('/')[4])] ?? ''}\n`;
    return [...newer, { id: 7, status: 'completed' }].map((r) => JSON.stringify(r)).join('\n');
  };
  return { call, posts, reads, tokens };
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

  it('reads Actions as the app, and annotations as the job, whose limit is shared', () => {
    const { call, tokens } = fake({ jobs: [lost], notes: { 1: NEVER } });
    rerun(ENV, call);
    expect(tokens.map((t) => [t.path.split('?')[0], t.token])).toEqual([
      ['repos/o/r/actions/runs/7/jobs', 'app'],
      ['repos/o/r/check-runs/1/annotations', undefined],
      ['repos/o/r/actions/workflows/3/runs', 'app'],
    ]);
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

describe('sweep', () => {
  const SWEEP = { ...ENV, GITHUB_WORKFLOW_REF: 'o/r/.github/workflows/rerun-unstarted.yml@refs/heads/main' };
  const SINCE = '2026-12-26T12:00:00Z';
  const NOW = Date.parse('2026-12-26T12:30:00Z');
  const finished = (id: number, more: object = {}) => ({
    id,
    run_attempt: 1,
    workflow_id: 5,
    head_branch: 'main',
    event: 'push',
    updated_at: SINCE,
    repo: 'o/r',
    ...more,
  });

  function world({
    since = SINCE,
    cancelled = [] as object[],
    failure = [] as object[],
    broken = 0,
    error = 'gone',
  } = {}) {
    const inner = fake({ jobs: [lost], notes: { 1: NEVER } });
    const reads: string[] = [];
    const asJob: string[] = [];
    const call: Call = (args, token) => {
      const path = args.find((a) => a.startsWith('repos/')) ?? '';
      reads.push(path);
      if (token !== 'app') asJob.push(path);
      if (path.includes('/rerun-unstarted.yml/')) return `${since}\n`;
      if (path.endsWith('/actions/workflows?per_page=100'))
        return [
          { id: 5, name: 'E2E' },
          { id: 6, name: 'Preview deploy' },
        ]
          .map((w) => JSON.stringify(w))
          .join('\n');
      const status = /actions\/runs\?status=(\w+)/.exec(path)?.[1];
      if (status) return (status === 'cancelled' ? cancelled : failure).map((r) => JSON.stringify(r)).join('\n');
      if (broken && path.includes(`/runs/${broken}/jobs`)) throw new Error(error);
      return inner.call(args, token);
    };
    const rerunIds = () => inner.posts.map((p) => Number(p.path.split('/')[5]));
    return { call, reads, rerunIds, asJob };
  }

  it('also runs again what failed or was cancelled since the last finished follow-up', () => {
    const { call, rerunIds, reads, asJob } = world({
      cancelled: [finished(20)],
      failure: [finished(21, { head_branch: null })],
    });
    expect(sweep(SWEEP, call, NOW)).toHaveLength(3);
    expect(asJob.filter((read) => !read.includes('/check-runs/'))).toEqual([]);
    expect(rerunIds()).toEqual([7, 20, 21]);
    expect(reads).toContain('repos/o/r/actions/workflows/rerun-unstarted.yml/runs?status=success&per_page=1');
    expect(reads).toContain('repos/o/r/actions/runs?status=cancelled&per_page=100');
    for (const branch of ['main', ''])
      expect(reads).toContain(`repos/o/r/actions/workflows/5/runs?branch=${branch}&event=push&per_page=20`);
  });

  it.each([
    ['finished before it', { updated_at: '2026-12-26T11:59:59Z' }],
    ["is a fork's", { repo: 'someone/r' }],
    ['has had its re-runs', { run_attempt: RERUNS + 1 }],
    ["isn't a watched workflow's", { workflow_id: 6 }],
    ['started this one', { id: 7 }],
  ])('leaves a run that %s', (_, more) => {
    const { call, rerunIds } = world({ cancelled: [finished(20, more)] });
    sweep(SWEEP, call, NOW);
    expect(rerunIds()).toEqual([7]);
  });

  it.each([
    ['no follow-up has finished yet', SWEEP, ''],
    ['Actions names no workflow', ENV, SINCE],
  ])('looks at its own run alone when %s', (_, env, since) => {
    const { call, rerunIds, reads } = world({ since, cancelled: [finished(20)] });
    expect(sweep(env, call, NOW)).toHaveLength(1);
    expect(rerunIds()).toEqual([7]);
    expect(reads.filter((read) => read.includes('actions/runs?status='))).toEqual([]);
  });

  it('goes on past a run it cannot read, then fails so the next one looks again', () => {
    const { call, rerunIds } = world({ cancelled: [finished(20), finished(21)], broken: 20 });
    expect(() => sweep(SWEEP, call, NOW)).toThrow('run 20: gone');
    expect(rerunIds()).toEqual([7, 21]);
  });
});

describe('sweep, when it cannot go on', () => {
  const NOW = Date.parse('2026-12-26T12:30:00Z');
  const env = { ...ENV, GITHUB_WORKFLOW_REF: 'o/r/.github/workflows/rerun-unstarted.yml@refs/heads/main' };
  const finished = (id: number, updated_at: string) =>
    JSON.stringify({ id, run_attempt: 1, workflow_id: 5, head_branch: 'main', event: 'push', updated_at, repo: 'o/r' });

  function world(failWith: string, updated = '2026-12-26T12:00:00Z') {
    const inner = fake({ jobs: [lost], notes: { 1: NEVER } });
    const posted: string[] = [];
    const call: Call = (args, token) => {
      const path = args.find((a) => a.startsWith('repos/')) ?? '';
      if (path.includes('/rerun-unstarted.yml/')) return '2026-12-01T00:00:00Z\n';
      if (path.endsWith('/actions/workflows?per_page=100')) return JSON.stringify({ id: 5, name: 'CI' });
      if (path.includes('?status=cancelled')) return [finished(20, updated), finished(21, updated)].join('\n');
      if (path.includes('?status=failure')) return '';
      if (args.includes('POST')) {
        posted.push(path);
        if (path.includes('/runs/20/')) throw new Error(failWith);
      }
      return inner.call(args, token);
    };
    return { call, posted };
  }

  it('looks no further back than the limit', () => {
    const { call, posted } = world('gone', '2026-12-26T10:29:59Z');
    expect(sweep(env, call, NOW)).toHaveLength(1);
    expect(posted).toHaveLength(1);
  });

  it('looks as far back as the limit', () => {
    const { call, posted } = world('gone', '2026-12-26T10:30:00Z');
    expect(() => sweep(env, call, NOW)).toThrow('run 20: gone');
    expect(posted).toHaveLength(3);
  });

  it('takes a run another follow-up started as done', () => {
    const { call } = world('This workflow is already running (HTTP 403)');
    expect(sweep(env, call, NOW)).toContain('Run 20 is already running again.');
  });

  it('stops at the rate limit', () => {
    const { call, posted } = world('API rate limit exceeded');
    expect(() => sweep(env, call, NOW)).toThrow('run 20: API rate limit exceeded');
    expect(posted).toHaveLength(2);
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
  it('waits for the workflows the script looks at again', () => {
    const yml = readFileSync(new URL('../.github/workflows/rerun-unstarted.yml', import.meta.url), 'utf8');
    expect((parse(yml) as { on: { workflow_run: { workflows: string[] } } }).on.workflow_run.workflows).toEqual(
      WATCHED,
    );
  });

  it('runs for attempts it may run again that failed or were cancelled', () => {
    const yml = readFileSync(new URL('../.github/workflows/rerun-unstarted.yml', import.meta.url), 'utf8');
    expect(yml).toContain(`github.event.workflow_run.run_attempt <= ${String(RERUNS)}`);
    expect(yml).toContain('contains(fromJSON(\'["failure", "cancelled"]\'), github.event.workflow_run.conclusion)');
    expect(yml).toContain('group: rerun-unstarted\n      cancel-in-progress: false');
  });
});
