import { describe, expect, it } from 'vitest';
import { MAX_FINDINGS, parseOutput, renderReport } from './report.ts';

const run = { runUrl: 'https://github.com/o/r/actions/runs/1', sha: 'abcdef1234567' };

describe('parseOutput', () => {
  it("reads each finding's rule, file, line and message, and the errors", () => {
    const json = JSON.stringify({
      results: [
        {
          check_id: 'a.b.c',
          path: 'src/x.ts',
          start: { line: 7, col: 1 },
          extra: { message: ' Do not.\n', severity: 'ERROR' },
        },
        { check_id: 'd', path: 'y.ts', start: { line: 'x' } },
        'junk',
      ],
      errors: [{ type: 'Syntax error', message: 'at line 2' }, { message: '' }, 3],
    });
    expect(parseOutput(json)).toEqual({
      findings: [
        { rule: 'a.b.c', path: 'src/x.ts', line: 7, message: 'Do not.' },
        { rule: 'd', path: 'y.ts', line: 0, message: '' },
      ],
      errors: ['Syntax error: at line 2'],
    });
  });

  it('reads no errors list as none', () => {
    expect(parseOutput('{"results":[]}')).toEqual({ findings: [], errors: [] });
  });

  it.each([[null], ['nope'], ['[]'], ['{}'], ['{"results":{}}']])('is null for %j', (json) => {
    expect(parseOutput(json)).toBeNull();
  });
});

describe('renderReport', () => {
  it('lists the findings with the run and commit, one line a cell', () => {
    const md = renderReport(
      {
        findings: [{ rule: 'r', path: 'a|b.ts', line: 2, message: 'two\nlines | here' }],
        errors: [],
      },
      run,
    );
    expect(md).toContain('found 1 finding: [the run](https://github.com/o/r/actions/runs/1)');
    expect(md).toContain('`abcdef1234`');
    expect(md).toContain('| `r` | `a\\|b.ts` | 2 | two lines \\| here |');
    expect(md).not.toContain("Semgrep's errors");
  });

  it('escapes a backslash, so one before a pipe cannot unescape it', () => {
    const md = renderReport(
      { findings: [{ rule: 'r', path: 'a.ts', line: 1, message: 'ends in \\| pipe' }], errors: [] },
      run,
    );
    expect(md).toContain('| ends in \\\\\\| pipe |');
  });

  it('caps the list, saying how many more, and shows errors with none found', () => {
    const findings = Array.from({ length: MAX_FINDINGS + 2 }, (_, i) => ({
      rule: `r${i}`,
      path: 'a.ts',
      line: i,
      message: 'm',
    }));
    const md = renderReport({ findings, errors: [] }, run);
    expect(md).toContain(`found ${MAX_FINDINGS + 2} findings`);
    expect(md).toContain('(2 more not listed)');
    expect(md).not.toContain(`r${MAX_FINDINGS}\``);
    const none = renderReport({ findings: [], errors: ['Syntax error: x'] }, run);
    expect(none).toContain('found 0 findings');
    expect(none).not.toContain('| Rule |');
    expect(none).toContain("## Semgrep's errors\n\n```text\nSyntax error: x\n```");
  });
});
