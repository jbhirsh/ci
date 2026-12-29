// Which events start review-when-green.yml's job: its `if`, read from the file and evaluated.

import { readFileSync } from 'node:fs';
import path from 'node:path';
import { runInNewContext } from 'node:vm';
import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';

const file = path.join(import.meta.dirname, '../.github/workflows/review-when-green.yml');
const workflow = parse(readFileSync(file, 'utf8')) as {
  on: { workflow_run: { workflows: string[] } };
  jobs: {
    review: {
      if: string;
      concurrency: { group: string; 'cancel-in-progress': boolean };
      steps: { uses: string; with: Record<string, unknown> }[];
    };
  };
};

/** The `if`, which reads as JavaScript once GitHub's three functions are given. */
function starts(event_name: 'status' | 'workflow_run', event: Record<string, unknown>): boolean {
  return runInNewContext(workflow.jobs.review.if, {
    github: { event_name, event: { repository: { default_branch: 'main' }, ...event } },
    contains: (all: string | string[] | undefined, one: string) => all?.includes(one) ?? false,
    startsWith: (text: string, start: string) => text.startsWith(start),
    fromJSON: JSON.parse,
  }) as boolean;
}

const finished = (name: string, head_branch: string, conclusion = 'success') =>
  starts('workflow_run', { workflow: { name }, workflow_run: { head_branch, conclusion } });

describe('a draft whose last check finishes is still looked at', () => {
  it('for every listed workflow that ran on the PR’s branch', () => {
    for (const name of workflow.on.workflow_run.workflows) {
      expect(finished(name, 'feat'), name).toBe(true);
      expect(finished(name, 'feat', 'skipped'), name).toBe(true);
    }
  });
  it('for a screen check posted as a status, passed or waiting for the tick', () => {
    expect(starts('status', { state: 'success' })).toBe(true);
    expect(starts('status', { state: 'failure', description: '2 screens changed: tick "Screens approved"' })).toBe(
      true,
    );
  });
  it('for a run on the default branch that posts on a PR’s commit with the Actions token', () => {
    for (const name of ['Visual review', 'PR GIFs attach', 'Smoke gate', 'Smoke gate for skipped builds']) {
      expect(workflow.on.workflow_run.workflows, name).toContain(name);
      expect(finished(name, 'main'), name).toBe(true);
    }
  });
});

describe('one run waits for the whole repository', () => {
  it('and looks at every draft, as the run it replaced was for another commit', () => {
    const { concurrency, steps } = workflow.jobs.review;
    expect(concurrency).toEqual({ group: 'review-green', 'cancel-in-progress': false });
    expect(steps.at(-1)?.with['every-draft']).toBe(true);
  });
});

describe('a run that can finish no draft starts nothing', () => {
  it('for BoardGames’ visual review, whose status starts this itself', () => {
    const from = (repo: string) =>
      starts('workflow_run', {
        repository: { default_branch: 'main', name: repo },
        workflow: { name: 'Visual review' },
        workflow_run: { head_branch: 'main', conclusion: 'success' },
      });
    expect(from('BoardGames')).toBe(false);
    expect(from('sift')).toBe(true);
  });
  it('for another workflow on the default branch', () => {
    for (const name of ['CI', 'E2E', 'Code Security', 'Mutation', 'PR', 'PR GIFs', 'Visual shots']) {
      expect(finished(name, 'main'), name).toBe(false);
    }
  });
  it('for a skipped run on the default branch, which posted nothing', () => {
    for (const name of ['Visual review', 'PR GIFs attach', 'Smoke gate for skipped builds']) {
      expect(finished(name, 'main', 'skipped'), name).toBe(false);
    }
  });
  it('for a red run or a red status', () => {
    expect(finished('CI', 'feat', 'failure')).toBe(false);
    expect(starts('status', { state: 'failure', description: 'a screen failed' })).toBe(false);
  });
});
