import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { runAsScript } from '../lib/test-script.ts';
import { judge } from './gate.ts';
import { parseReport, parseScope } from './report.ts';

const CWD = '/home/runner/work/sift/sift';
const at = (line: number, status: string) => ({
  status,
  location: { start: { line }, end: { line } },
});

afterEach(() => vi.restoreAllMocks());

describe('judge, on its edges', () => {
  const report = {
    files: {
      'a.ts': { mutants: [at(1, 'Killed'), at(2, 'Survived')] },
      'b.ts': { mutants: [at(1, 'Killed')] },
      'c.ts': { mutants: [at(1, 'Survived')] },
      'none.ts': { mutants: [] },
    },
  };
  it('prints each file, a blank line, then why it failed and what to do', () => {
    expect(judge(report, null, 50, CWD)).toEqual({
      pass: false,
      lines: [
        '  [FAIL] 0.00%  c.ts',
        '  [ok] 50.00%  a.ts',
        '  [ok] 100.00%  b.ts',
        '  [none] nothing scorable — none.ts',
        '',
        'Mutation score below 50% for 1 file(s):',
        '  - c.ts: 0.00%',
        'Write tests that kill the surviving mutants (see the HTML report) to clear the bar.',
      ],
    });
  });
  it('counts only the files that have a score as scored', () => {
    expect(judge(report, null, 0, CWD)).toEqual({
      pass: true,
      lines: [
        '  [ok] 0.00%  c.ts',
        '  [ok] 50.00%  a.ts',
        '  [ok] 100.00%  b.ts',
        '  [none] nothing scorable — none.ts',
        '',
        'All 3 scored file(s) >= 0% mutation score.',
      ],
    });
  });
});

describe('main, on its edges', () => {
  it('prints the verdict, and puts it in the summary in a fence', async () => {
    const root = mkdtempSync(path.join(tmpdir(), 'gate-main-'));
    mkdirSync(path.join(root, '.github'));
    writeFileSync(
      path.join(root, '.github', 'ci.json'),
      JSON.stringify({ mutation: { perFileThreshold: 50 } }),
    );
    mkdirSync(path.join(root, 'reports', 'mutation'), { recursive: true });
    writeFileSync(
      path.join(root, 'reports', 'mutation', 'mutation.json'),
      JSON.stringify({ files: { 'a.ts': { mutants: [at(1, 'Killed')] } } }),
    );
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    const summary = path.join(root, 'summary.md');
    writeFileSync(summary, '');
    const file = new URL('./gate.ts', import.meta.url).pathname;
    const code = await runAsScript(file, [], {
      APP_ROOT: root,
      GITHUB_STEP_SUMMARY: summary,
    });
    expect(code).toBe(0);
    expect(log).toHaveBeenCalledWith(
      '  [ok] 100.00%  a.ts\n\nAll 1 scored file(s) >= 50% mutation score.',
    );
    expect(readFileSync(summary, 'utf8')).toContain(
      '### Per-file mutation scores\n\n```\n  [ok] 100.00%  a.ts\n\nAll 1 scored file(s) >= 50% mutation score.\n```',
    );
  });
});

describe('parseReport and parseScope, on their edges', () => {
  it('reads no report from missing or broken text', () => {
    expect(parseReport(null)).toBeNull();
    expect(parseReport('{')).toBeNull();
    expect(parseReport('')).toBeNull();
    expect(parseReport('{"files": {}}')).toEqual({ files: {} });
  });
  it('reads a range only whole, of any number of digits', () => {
    expect(parseScope(['a.ts:10-20'], CWD).get('a.ts')).toEqual([[10, 20]]);
    expect(parseScope(['a.ts:3-4x'], CWD).get('a.ts:3-4x')).toBeNull();
    expect(parseScope(['a.ts:3-4x'], CWD).has('a.ts')).toBe(false);
  });
});
