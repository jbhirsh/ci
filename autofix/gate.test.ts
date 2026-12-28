import { describe, expect, it } from 'vitest';
import { latestRuns, main, notGreen, pendingWorkflows, runsFromApi, workflowPath } from './gate.ts';
import { SHA, run } from './test-gate.ts';

const SELF = '.github/workflows/claude-autofix.yml';

describe('workflowPath', () => {
  it('takes the path out of github.workflow_ref', () => {
    expect(workflowPath('jbhirsh/sift/.github/workflows/claude-autofix.yml@refs/heads/main')).toBe(
      '.github/workflows/claude-autofix.yml',
    );
  });
  it('fails anything else', () => {
    expect(() => workflowPath('claude-autofix.yml')).toThrow('not a workflow ref');
  });
});

describe('runsFromApi', () => {
  it('reads a page, or the pages --slurp prints', () => {
    const page = { total_count: 1, workflow_runs: [{ ...run({}), extra: 1 }] };
    expect(runsFromApi(page)).toEqual([run({})]);
    expect(runsFromApi([page, { workflow_runs: [run({ id: 2, conclusion: null })] }])).toEqual([
      run({}),
      run({ id: 2, conclusion: null }),
    ]);
  });
  it("keeps a run's title, which names the PR of one started by hand", () => {
    const titled = { ...run({}), display_title: 'Visual shots · PR #5' };
    expect(runsFromApi({ workflow_runs: [titled] })).toEqual([titled]);
    expect(runsFromApi({ workflow_runs: [{ ...run({}), display_title: 7 }] })).toStrictEqual([run({})]);
  });
  it('fails what is not a page of runs', () => {
    expect(() => runsFromApi(null)).toThrow('page of workflow runs');
    expect(() => runsFromApi(null)).toThrow('expected a page');
    expect(() => runsFromApi({ workflow_runs: [null] })).toThrow('must be an object');
    expect(() => runsFromApi({ workflow_runs: [{ ...run({}), status: 1 }] })).toThrow('missing a field');
  });
});

describe('latestRuns', () => {
  it('keeps the newest pull_request run of each workflow', () => {
    const latest = latestRuns(
      [
        run({ id: 3, status: 'in_progress' }),
        run({ id: 1 }),
        run({ id: 9, event: 'push' }),
        run({ id: 2, name: 'E2E' }),
      ],
      (r) => r.name,
    );
    expect(latest.get('CI')?.id).toBe(3);
    expect(latest.get('E2E')?.id).toBe(2);
  });
});

describe('pendingWorkflows', () => {
  const skip = { self: SELF, exempt: ['PR pictures'] };
  it('names every pull-request workflow still running, by name', () => {
    const runs = [
      run({ id: 1, name: 'CI', status: 'completed', conclusion: 'failure' }),
      run({
        id: 2,
        name: 'Smoke gate',
        path: '.github/workflows/smoke.yml',
        status: 'in_progress',
        conclusion: null,
      }),
      run({
        id: 3,
        name: 'E2E',
        path: '.github/workflows/e2e.yml',
        status: 'queued',
        conclusion: null,
      }),
    ];
    expect(pendingWorkflows(runs, skip)).toEqual(['E2E', 'Smoke gate']);
  });
  it("leaves out autofix's own runs, exempt workflows and other events", () => {
    const runs = [
      run({ id: 1, name: 'Claude autofix', path: SELF, status: 'in_progress', conclusion: null }),
      run({
        id: 2,
        name: 'PR pictures',
        path: '.github/workflows/pr-pictures.yml',
        status: 'queued',
        conclusion: null,
      }),
      run({
        id: 3,
        event: 'push',
        path: '.github/workflows/push.yml',
        status: 'queued',
        conclusion: null,
      }),
    ];
    expect(pendingWorkflows(runs, skip)).toEqual([]);
  });
  it('waits for a re-run of a finished workflow', () => {
    const runs = [run({ id: 1 }), run({ id: 5, status: 'queued', conclusion: null })];
    expect(pendingWorkflows(runs, skip)).toEqual(['CI']);
    expect(pendingWorkflows([], skip)).toEqual([]);
  });
});

describe('notGreen', () => {
  it('names each file not completed/success, no run included', () => {
    const runs = [
      run({ id: 1 }),
      run({
        id: 2,
        name: 'Claude Review',
        path: '.github/workflows/claude-review.yml',
        status: 'in_progress',
        conclusion: null,
      }),
    ];
    expect(notGreen(runs, ['ci.yml', 'claude-review.yml', 'e2e.yml'])).toEqual([
      'claude-review.yml (in_progress/none)',
      'e2e.yml (no run)',
    ]);
    expect(notGreen([run({})], ['ci.yml'])).toEqual([]);
  });
});

describe('main', () => {
  const env = {
    GITHUB_REPOSITORY: 'jbhirsh/app',
    HEAD_SHA: SHA,
    WORKFLOW_REF: 'jbhirsh/app/.github/workflows/claude-autofix.yml@refs/heads/main',
    BASE_REF: 'main',
  };

  it('answers green for the files named', () => {
    const out = main(['green', 'ci.yml', 'claude-review.yml'], env, {
      root: '.',
      fetchRuns: () => ({ workflow_runs: [run({})] }),
    });
    expect(out).toBe('claude-review.yml (no run)');
  });
});
