import { spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';

const action: { runs: { steps: { name?: string; run?: string }[] } } = parse(
  readFileSync(new URL('./action.yml', import.meta.url), 'utf8'),
);
const main = action.runs.steps.find((step) => step.name === 'Run Stryker (main, incremental)')!.run!;

/** Runs main's step over a restored baseline, with a Stryker that exits `status`, saving or not. */
function run({ status, saves }: { status: number; saves: boolean }) {
  const root = mkdtempSync(path.join(tmpdir(), 'mutation-main-'));
  mkdirSync(path.join(root, 'reports'));
  const results = path.join(root, 'reports/stryker-incremental.json');
  writeFileSync(results, '{}');
  // As the cache restores it: older than the run.
  utimesSync(results, new Date(0), new Date(0));
  const stryker = path.join(root, 'node_modules/.bin/stryker');
  mkdirSync(path.dirname(stryker), { recursive: true });
  writeFileSync(stryker, `#!/bin/sh\n${saves ? 'echo new > reports/stryker-incremental.json\n' : ''}exit ${status}\n`);
  chmodSync(stryker, 0o755);
  // As the runner runs a `shell: bash` step.
  return spawnSync('bash', ['--noprofile', '--norc', '-eo', 'pipefail', '-c', main], {
    cwd: root,
    env: { PATH: process.env.PATH, RUNNER_TEMP: root, MINUTES: '1', CONFIG: 'stryker.config.json' },
    encoding: 'utf8',
  });
}

describe("main's Stryker step", () => {
  it('passes a run that saves its results', () => {
    expect(run({ status: 0, saves: true })).toMatchObject({ status: 0, stdout: '' });
  });

  it('only warns when the results were saved, as below the threshold', () => {
    const done = run({ status: 1, saves: true });
    expect(done.status).toBe(0);
    expect(done.stdout).toContain('::warning::Stryker exited 1');
  });

  it('fails a run that saved nothing, as a first test run that timed out', () => {
    const done = run({ status: 1, saves: false });
    expect(done.status).toBe(1);
    expect(done.stdout).toContain("main's baseline is stale");
  });

  it('only warns when the run was cut off and saved part of its results', () => {
    expect(run({ status: 124, saves: true }).status).toBe(0);
  });

  it('fails a run cut off before it saved anything', () => {
    expect(run({ status: 124, saves: false }).status).toBe(124);
  });
});
