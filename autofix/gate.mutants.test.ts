import { describe, expect, it } from 'vitest';
import { latestRuns, main, notGreen, runsFromApi, workflowPath } from './gate.ts';
import { SHA, run } from './test-gate.ts';

describe('workflowPath, on its edges', () => {
  it('takes only a ref that starts with owner/repo, then the workflow path', () => {
    expect(() => workflowPath('x/jbhirsh/sift/.github/workflows/claude-autofix.yml@refs/heads/main')).toThrow(
      'not a workflow ref',
    );
  });
});

describe('runsFromApi, on its edges', () => {
  it('names what a run is, and each field it lacks', () => {
    expect(() => runsFromApi({ workflow_runs: ['x'] })).toThrow('a workflow run must be an object');
    expect(() => runsFromApi({ workflow_runs: [5] })).toThrow('a workflow run must be an object');
    for (const [field, value] of [
      ['id', '7'],
      ['name', 7],
      ['path', 7],
      ['event', 7],
      ['status', 7],
      ['conclusion', 7],
      ['conclusion', undefined],
    ] as const) {
      expect(() => runsFromApi({ workflow_runs: [{ ...run({ id: 7 }), [field]: value }] }), field).toThrow(
        /^workflow run (7|undefined) is missing a field$/,
      );
    }
  });
});

describe('latestRuns, on its edges', () => {
  it('keeps the first of two runs with the same id', () => {
    const latest = latestRuns([run({ id: 4, name: 'first' }), run({ id: 4, name: 'second' })], () => 'k');
    expect(latest.get('k')?.name).toBe('first');
  });
});

describe('notGreen, on its edges', () => {
  it('is green only for a run both completed and a success', () => {
    const states = [
      ['completed', 'failure', 'ci.yml (completed/failure)'],
      ['in_progress', 'success', 'ci.yml (in_progress/success)'],
      ['completed', null, 'ci.yml (completed/none)'],
      ['queued', null, 'ci.yml (queued/none)'],
    ] as const;
    for (const [status, conclusion, said] of states) {
      expect(notGreen([run({ status, conclusion })], ['ci.yml'])).toEqual([said]);
    }
  });
});

describe('main, on its edges', () => {
  const env = {
    GITHUB_REPOSITORY: 'jbhirsh/app',
    HEAD_SHA: SHA,
    WORKFLOW_REF: 'jbhirsh/app/.github/workflows/claude-autofix.yml@refs/heads/main',
  };
  const io = { root: '.', fetchRuns: () => ({ workflow_runs: [] }) };

  it('needs no workflow ref to say which files are green', () => {
    const without = { ...env, WORKFLOW_REF: undefined };
    expect(main(['green', 'ci.yml'], without, io)).toBe('ci.yml (no run)');
  });
  it('takes only owner/name for a repository and a whole 40-digit hash for a head', () => {
    for (const GITHUB_REPOSITORY of ['a/b/c', 'a/b/', '/a/b', 'a b/c']) {
      expect(() => main(['green', 'ci.yml'], { ...env, GITHUB_REPOSITORY }, io)).toThrow('owner/name');
    }
    for (const HEAD_SHA of [`${SHA}0`, `z${SHA}`, `${SHA}\n`, SHA.toUpperCase()]) {
      expect(() => main(['green', 'ci.yml'], { ...env, HEAD_SHA }, io)).toThrow('commit SHA');
    }
  });
});
