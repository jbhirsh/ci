import { chmodSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { runAsScript } from '../lib/test-script.ts';
import { testApp } from '../review/testApp.ts';
import { latestRuns, main, notGreen, runsFromApi, workflowPath } from './gate.ts';
import type { Run } from './gate.ts';

const SHA = '0123456789abcdef0123456789abcdef01234567';

function run(over: Partial<Run>): Run {
  return {
    id: 1,
    name: 'CI',
    path: '.github/workflows/ci.yml',
    event: 'pull_request',
    status: 'completed',
    conclusion: 'success',
    ...over,
  };
}

describe('workflowPath, on its edges', () => {
  it('takes only a ref that starts with owner/repo, then the workflow path', () => {
    expect(() =>
      workflowPath('x/jbhirsh/sift/.github/workflows/claude-autofix.yml@refs/heads/main'),
    ).toThrow('not a workflow ref');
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
      expect(
        () => runsFromApi({ workflow_runs: [{ ...run({ id: 7 }), [field]: value }] }),
        field,
      ).toThrow(/^workflow run (7|undefined) is missing a field$/);
    }
  });
});

describe('latestRuns, on its edges', () => {
  it('keeps the first of two runs with the same id', () => {
    const latest = latestRuns(
      [run({ id: 4, name: 'first' }), run({ id: 4, name: 'second' })],
      () => 'k',
    );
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

  it('reads the exemptions from main when no base is named', () => {
    const root = testApp({
      '.github/ci.json': JSON.stringify({ autofix: { exempt: { 'PR pictures': 'pictures' } } }),
    });
    const runs = [
      run({ id: 2, name: 'PR pictures', path: 'v.yml', status: 'queued', conclusion: null }),
    ];
    expect(main(['pending'], env, { root, fetchRuns: () => ({ workflow_runs: runs }) })).toBe('');
    expect(
      main(
        ['pending'],
        { ...env, BASE_REF: '' },
        { root, fetchRuns: () => ({ workflow_runs: runs }) },
      ),
    ).toBe('');
  });
  it('needs no workflow ref to say which files are green', () => {
    const without = { ...env, WORKFLOW_REF: undefined };
    expect(main(['green', 'ci.yml'], without, io)).toBe('ci.yml (no run)');
  });
  it('takes only owner/name for a repository and a whole 40-digit hash for a head', () => {
    for (const GITHUB_REPOSITORY of ['a/b/c', 'a/b/', '/a/b', 'a b/c']) {
      expect(() => main(['green', 'ci.yml'], { ...env, GITHUB_REPOSITORY }, io)).toThrow(
        'owner/name',
      );
    }
    for (const HEAD_SHA of [`${SHA}0`, `z${SHA}`, `${SHA}\n`, SHA.toUpperCase()]) {
      expect(() => main(['green', 'ci.yml'], { ...env, HEAD_SHA }, io)).toThrow('commit SHA');
    }
  });
});

describe('the command line', () => {
  afterEach(() => vi.restoreAllMocks());

  it("asks gh for the head's runs, all of them, and prints the answer", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'gate-cli-'));
    const bin = path.join(dir, 'bin');
    mkdirSync(bin);
    const asked = path.join(dir, 'asked.txt');
    // More than the default buffer holds, as a busy PR's pages are.
    const page = { workflow_runs: [run({ id: 1 })], padding: 'x'.repeat(2 * 1024 * 1024) };
    writeFileSync(path.join(dir, 'runs.json'), JSON.stringify([page]));
    writeFileSync(
      path.join(bin, 'gh'),
      `#!/bin/sh\necho "$@" > "${asked}"\ncat "${dir}/runs.json"\n`,
    );
    chmodSync(path.join(bin, 'gh'), 0o755);
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    const file = new URL('./gate.ts', import.meta.url).pathname;
    const code = await runAsScript(file, ['green', 'ci.yml', 'e2e.yml'], {
      PATH: `${bin}:${process.env.PATH}`,
      GITHUB_REPOSITORY: 'jbhirsh/app',
      HEAD_SHA: SHA,
      APP_ROOT: dir,
    });
    expect(code).toBe(0);
    expect(log).toHaveBeenCalledWith('e2e.yml (no run)');
    expect(readFileSync(asked, 'utf8').trim()).toBe(
      `api --paginate --slurp repos/jbhirsh/app/actions/runs?head_sha=${SHA}&event=pull_request&per_page=100`,
    );
  });
});
