import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { program } from '../lib/test-programs.ts';
import { main } from './summary.ts';
import { modelOf } from './test-page.ts';
import { answers, env, options } from './test-summary-mutants.ts';

vi.mock('node:child_process', async () => (await import('../lib/test-programs.ts')).childProcess);

describe('main', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  function folder() {
    const dir = mkdtempSync(path.join(tmpdir(), 'summary-mutants-main-'));
    vi.stubEnv('GITHUB_STEP_SUMMARY', path.join(dir, 'summary.md'));
    vi.stubEnv('GITHUB_OUTPUT', path.join(dir, 'output'));
    return dir;
  }
  const artifact = (dir: string) => path.join(dir, 'job-summary', 'job-summary-accessibility-audit');

  it('asks gh, with its answers as text', async () => {
    const dir = folder();
    const all: Record<string, unknown> = answers();
    program('gh', ([, route]) => {
      const answer = all[route];
      return answer === undefined ? { status: 1, stderr: 'HTTP 404\n' } : JSON.stringify(answer);
    });
    await main({ ...env, RUNNER_TEMP: dir }, undefined, options);
    expect(readFileSync(path.join(artifact(dir), 'record.json'), 'utf8')).toContain('"seconds":300');
    expect(modelOf(readFileSync(path.join(artifact(dir), 'report.html'), 'utf8')).job).toBe('Accessibility audit');
  });
});
