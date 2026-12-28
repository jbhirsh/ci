import { chmodSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { runAsScript } from '../lib/test-script.ts';
import { testApp } from '../review/testApp.ts';
import { main } from './gate.ts';
import { SHA, run } from './test-gate.ts';

describe('main, on its edges', () => {
  const env = {
    GITHUB_REPOSITORY: 'jbhirsh/app',
    HEAD_SHA: SHA,
    WORKFLOW_REF: 'jbhirsh/app/.github/workflows/claude-autofix.yml@refs/heads/main',
  };

  it('reads the exemptions from main when no base is named', () => {
    const root = testApp({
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
    const dir = mkdtempSync(path.join(tmpdir(), 'gate-cli-'));
    const bin = path.join(dir, 'bin');
    mkdirSync(bin);
    const asked = path.join(dir, 'asked.txt');
    // More than the default buffer holds, as a busy PR's pages are.
    const page = { workflow_runs: [run({ id: 1 })], padding: 'x'.repeat(2 * 1024 * 1024) };
    writeFileSync(path.join(dir, 'runs.json'), JSON.stringify([page]));
    writeFileSync(path.join(bin, 'gh'), `#!/bin/sh\necho "$@" > "${asked}"\ncat "${dir}/runs.json"\n`);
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
      `api --paginate --slurp repos/jbhirsh/app/actions/runs?head_sha=${SHA}&per_page=100`,
    );
  });
});
