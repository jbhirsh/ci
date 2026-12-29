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
  actor: { login: string };
};

/** A start by the description's job (visual-review/start.ts). */
const dispatch = { inputs: { pr: '3', sha: 'abc' }, event_name: 'workflow_dispatch' };

/** A run's job, with GitHub's expressions read as JavaScript. */
function caller(file: string) {
  const workflow = parse(readFileSync(path.join(import.meta.dirname, file), 'utf8')) as {
    'run-name': string;
    jobs: { screens: Job };
  };
  const { jobs } = workflow;
  const job = jobs.screens;
  // A start by number has no workflow_run; GitHub reads its fields as empty.
  const read = (expression: string, workflow_run: Run | null) =>
    runInNewContext(expression.replaceAll('github.event.workflow_run.', 'github.event.workflow_run?.'), {
      github: {
        repository: 'o/app',
        event_name: workflow_run ? 'workflow_run' : dispatch.event_name,
        event: { repository: { default_branch: 'main' }, workflow_run },
      },
      inputs: workflow_run ? {} : dispatch.inputs,
      contains: (all: string, one: string) => all?.includes(one) ?? false,
    }) as unknown;
  return {
    title: workflow['run-name'],
    job,
    starts: (run: Run | null) => read(job.if, run),
    group: (run: Run | null) =>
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
  actor: { login: 'jbhirsh' },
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
    expect(title).toBe('Visual review · ${{ inputs.sha || github.event.workflow_run.head_sha }}');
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
  it('skips a canceled GIF run, never a canceled screenshot run', () => {
    expect(starts(run('pr-gif', { conclusion: 'cancelled' }))).toBe(false);
    expect(starts(run('pr-gif'))).toBe(true);
    expect(starts(run(shots, { conclusion: 'cancelled' }))).toBe(true);
  });
  it("takes a start by number, in the commit's group", () => {
    expect(starts(null)).toBe(true);
    expect(group(null)).toBe(commit);
  });
  it("starts on a description run's finish only for Dependabot, whose job can't start it", () => {
    const bot = { actor: { login: 'dependabot[bot]' } };
    expect(starts(run('pr-description'))).toBe(false);
    expect(starts(run('pr-description', bot))).toBe(true);
    expect(starts(run('pr-description', { ...bot, conclusion: 'cancelled' }))).toBe(false);
  });
});
