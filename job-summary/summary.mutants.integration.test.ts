// summary.ts's main asking the real gh (a stand-in on PATH).

import { chmodSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { main } from './summary.ts';
import { modelOf } from './test-page.ts';
import { answers, env, options } from './test-summary-mutants.ts';

describe('main', () => {
  const saved = { PATH: process.env.PATH, GITHUB_STEP_SUMMARY: process.env.GITHUB_STEP_SUMMARY };
  afterEach(() => {
    process.env.PATH = saved.PATH;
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

  it('asks the real gh, with its answers as text', async () => {
    const dir = folder();
    const bin = mkdtempSync(path.join(tmpdir(), 'summary-mutants-bin-'));
    mkdirSync(bin, { recursive: true });
    writeFileSync(path.join(bin, 'answers.json'), JSON.stringify(answers()));
    writeFileSync(
      path.join(bin, 'gh'),
      `#!${process.execPath}
const all = JSON.parse(require('node:fs').readFileSync(${JSON.stringify(path.join(bin, 'answers.json'))}, 'utf8'));
const answer = all[process.argv[3]];
if (answer === undefined) { console.error('HTTP 404'); process.exit(1); }
process.stdout.write(JSON.stringify(answer));
`,
    );
    chmodSync(path.join(bin, 'gh'), 0o755);
    process.env.PATH = `${bin}${path.delimiter}${saved.PATH}`;
    await main({ ...env, RUNNER_TEMP: dir }, undefined, options);
    expect(readFileSync(path.join(artifact(dir), 'record.json'), 'utf8')).toContain('"seconds":300');
    expect(modelOf(readFileSync(path.join(artifact(dir), 'report.html'), 'utf8')).job).toBe('Accessibility audit');
  });
});
