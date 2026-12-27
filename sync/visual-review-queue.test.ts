// Which visual review runs start, and which replace each other while they wait. Each caller's job `if`
// and concurrency group are read from the file and evaluated.

import { readFileSync } from 'node:fs';
import path from 'node:path';
import { runInNewContext } from 'node:vm';
import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';

type Job = { if: string; concurrency: { group: string; 'cancel-in-progress': boolean; queue?: string } };
type Run = {
  path: string;
  head_branch: string;
  head_sha: string;
  id: number;
  event: string;
  display_title: string;
  conclusion: string;
};

/** A run's job, with GitHub's expressions read as JavaScript. */
function caller(file: string) {
  const workflow = parse(readFileSync(path.join(import.meta.dirname, file), 'utf8')) as {
    'run-name': string;
    jobs: { screens: Job };
  };
  const { jobs } = workflow;
  const job = jobs.screens;
  const read = (expression: string, workflow_run: Run) =>
    runInNewContext(expression, {
      github: { repository: 'o/app', event: { repository: { default_branch: 'main' }, workflow_run } },
      contains: (all: string, one: string) => all.includes(one),
    }) as unknown;
  return {
    title: workflow['run-name'],
    job,
    starts: (run: Run) => read(job.if, run),
    group: (run: Run) =>
      job.concurrency.group.replace(/\$\{\{([\s\S]*?)\}\}/g, (_, expression: string) => String(read(expression, run))),
  };
}

const run = (workflow: string, over: Partial<Run> = {}): Run => ({
  path: `.github/workflows/${workflow}.yml`,
  head_branch: 'feat',
  head_sha: 'abc',
  id: 7,
  event: 'pull_request',
  display_title: 'A change',
  conclusion: 'success',
  ...over,
});

describe.each([
  ['./callers/visual-review.yml', 'e2e'],
  ['./variants/BoardGames/visual-review.yml', 'visual-shots'],
  ['./variants/sift/visual-review.yml', 'ci'],
])('%s', (file, shots) => {
  const { title, job, starts, group } = caller(file);
  const commit = 'visual-review-o/app-abc';
  const alone = 'visual-review-o/app-7';

  it('names its commit in the title, for cancel-older', () => {
    expect(title).toBe('Visual review · ${{ github.event.workflow_run.head_sha }}');
  });
  it('keeps one waiting run for each commit of a PR', () => {
    expect(job.concurrency['cancel-in-progress']).toBe(false);
    expect(job.concurrency.queue).toBeUndefined();
    for (const workflow of [shots, 'pr-gif', 'pr-description']) expect(group(run(workflow))).toBe(commit);
    const byHand = run(shots, { event: 'workflow_dispatch', display_title: 'Shots · PR #3' });
    expect(group(byHand)).toBe(commit);
  });
  it('lets no run replace another when it might review something else, or nothing', () => {
    // main's shots settle the PRs that wait on them
    expect(group(run(shots, { event: 'push', head_branch: 'main' }))).toBe(alone);
    // a mockup
    expect(group(run(shots, { event: 'workflow_dispatch', head_branch: 'main' }))).toBe(alone);
    // by hand on a branch, naming no PR
    expect(group(run(shots, { event: 'workflow_dispatch' }))).toBe(alone);
    // a workflow the review ignores
    expect(group(run('pr-gif-manual'))).toBe(alone);
  });
  it('skips a canceled GIF or description run, never a canceled screenshot run', () => {
    expect(starts(run('pr-gif', { conclusion: 'cancelled' }))).toBe(false);
    expect(starts(run('pr-description', { conclusion: 'cancelled' }))).toBe(false);
    expect(starts(run('pr-description', { conclusion: 'failure' }))).toBe(true);
    expect(starts(run(shots, { conclusion: 'cancelled' }))).toBe(true);
  });
});
