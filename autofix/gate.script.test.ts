import { afterEach, describe, expect, it, vi } from 'vitest';
import { committed, program } from '../lib/test-programs.ts';
import { runAsScript } from '../lib/test-script.ts';
import { main } from './gate.ts';
import { SHA, run } from './test-gate.ts';

vi.mock('node:child_process', async () => (await import('../lib/test-programs.ts')).childProcess);

describe('main, on its edges', () => {
  const env = {
    GITHUB_REPOSITORY: 'jbhirsh/app',
    HEAD_SHA: SHA,
    WORKFLOW_REF: 'jbhirsh/app/.github/workflows/claude-autofix.yml@refs/heads/main',
  };

  it('reads the exemptions from main when no base is named', () => {
    const root = committed({
      '.github/ci.json': JSON.stringify({ autofix: { exempt: { 'PR pictures': 'pictures' } } }),
    });
    const runs = [run({ id: 2, name: 'PR pictures', path: 'v.yml', status: 'queued', conclusion: null })];
    expect(main(['pending'], env, { root, fetchRuns: () => ({ workflow_runs: runs }) })).toBe('');
    expect(main(['pending'], { ...env, BASE_REF: '' }, { root, fetchRuns: () => ({ workflow_runs: runs }) })).toBe('');
  });
});

describe('the command line', () => {
  afterEach(() => vi.restoreAllMocks());

  it("asks gh for the head's runs, all of them, and prints the answer", async () => {
    const asked: string[] = [];
    // More than the default buffer holds, as a busy PR's pages are.
    const page = { workflow_runs: [run({ id: 1 })], padding: 'x'.repeat(2 * 1024 * 1024) };
    program('gh', (args) => {
      asked.push(args.join(' '));
      return JSON.stringify([page]);
    });
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    const file = new URL('./gate.ts', import.meta.url).pathname;
    const code = await runAsScript(file, ['green', 'ci.yml', 'e2e.yml'], {
      GITHUB_REPOSITORY: 'jbhirsh/app',
      HEAD_SHA: SHA,
      APP_ROOT: committed({}),
    });
    expect(code).toBe(0);
    expect(log).toHaveBeenCalledWith('e2e.yml (no run)');
    expect(asked).toEqual([`api --paginate --slurp repos/jbhirsh/app/actions/runs?head_sha=${SHA}&per_page=100`]);
  });
});
