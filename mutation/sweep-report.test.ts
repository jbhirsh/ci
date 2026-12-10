import { readFileSync } from 'node:fs';
import path from 'node:path';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { stepOutputs } from '../lib/test-script.ts';
import {
  build,
  failedTests,
  fileCounts,
  filesLeft,
  lastLines,
  main,
  MAX_LOG_LINES,
  plain,
  readLogs,
  REFUSED_LINES,
  TEST_GLOBS,
  TOP_FILES,
} from './sweep-report.ts';
import { cleanRepos, isolateGit, repo, writeFiles } from './test-repo.ts';
import type { Report } from './report.ts';

// BoardGames' shard 2 of 2 December, as Stryker printed it (colours kept).
const FAILED_LOG = [
  '\u001b[32m00:34:57 (2352) INFO DryRunExecutor\u001b[39m Starting initial test run.',
  '\u001b[91m00:36:14 (2352) ERROR DryRunExecutor\u001b[39m One or more tests failed in the initial test run:',
  '\twhat the site has > is held to the site’s own score pads',
  '',
  "\t\texpected Set{ '7-wonders', …(5) } to deeply equal Set{ '7-wonders', …(6) }",
  '\u001b[91m00:36:14 (2352) ERROR Stryker\u001b[39m There were failed tests in the initial test run.',
  'ConfigError: There were failed tests in the initial test run.',
].join('\n');

const base = { runUrl: 'https://github.com/o/r/actions/runs/9', sha: 'abcdef1234567', cwd: '/app' };

const mutants = (statuses: string[]) => statuses.map((status) => ({ status }));

describe('plain', () => {
  it('takes out the colour codes and leaves the text', () => {
    expect(plain('\u001b[91mred\u001b[39m and \u001b[1;32mbold\u001b[0m')).toBe('red and bold');
  });
});

describe('failedTests', () => {
  it("quotes Stryker's lines from the failure to its own error, blanks dropped", () => {
    expect(failedTests(FAILED_LOG)).toEqual([
      '00:36:14 (2352) ERROR DryRunExecutor One or more tests failed in the initial test run:',
      '\twhat the site has > is held to the site’s own score pads',
      "\t\texpected Set{ '7-wonders', …(5) } to deeply equal Set{ '7-wonders', …(6) }",
    ]);
  });

  it('is null for a log with no failed initial run', () => {
    expect(failedTests('INFO all good\nDone in 3 minutes.')).toBeNull();
  });

  it('keeps at most MAX_LOG_LINES after the first, to the end when no error follows', () => {
    const log = [
      'One or more tests failed in the initial test run:',
      ...Array.from({ length: MAX_LOG_LINES + 5 }, (_, i) => `line ${i}`),
    ].join('\n');
    const lines = failedTests(log) ?? [];
    expect(lines).toHaveLength(MAX_LOG_LINES + 1);
    expect(lines.at(-1)).toBe(`line ${MAX_LOG_LINES - 1}`);
  });
});

describe('lastLines', () => {
  it('gives the last non-blank lines', () => {
    expect(lastLines('a\n\nb\nc\n\n', 2)).toEqual(['b', 'c']);
    expect(lastLines('a\nb', 30)).toEqual(['a', 'b']);
  });
});

describe('filesLeft', () => {
  it('lists files with mutants left alive, most first, then by name, relative', () => {
    const report: Report = {
      files: {
        '/app/src/b.ts': { mutants: mutants(['Survived', 'NoCoverage', 'Killed']) },
        '/app/src/a.ts': { mutants: mutants(['Survived', 'Killed', 'Killed', 'Survived']) },
        '/app/src/c.ts': { mutants: mutants(['Killed']) },
        'src/d.ts': { mutants: mutants(['NoCoverage']) },
        'src/e.ts': {},
      },
    };
    expect(filesLeft(report, '/app')).toEqual([
      { file: 'src/a.ts', survived: 2, noCoverage: 0, valid: 4, score: 50 },
      { file: 'src/b.ts', survived: 1, noCoverage: 1, valid: 3, score: (1 / 3) * 100 },
      { file: 'src/d.ts', survived: 0, noCoverage: 1, valid: 1, score: 0 },
    ]);
    expect(filesLeft({}, '/app')).toEqual([]);
    // fileCounts keeps every file, those with none left alive too, in order.
    expect(fileCounts(report, '/app').map((f) => [f.file, f.valid])).toEqual([
      ['src/b.ts', 3],
      ['src/a.ts', 4],
      ['src/c.ts', 1],
      ['src/d.ts', 1],
      ['src/e.ts', 0],
    ]);
  });
});

describe('build', () => {
  it('reports a failed first run with the failed shards, their files and tests', () => {
    const report = build({
      ...base,
      results: { plan: 'success', shard: 'failure', merge: 'failure' },
      logs: [
        { shard: 1, files: ['src/a.ts'], log: 'fine' },
        { shard: 2, files: ['src/c.ts', 'src/b.ts'], log: FAILED_LOG },
        { shard: 3, files: ['src/b.ts'], log: FAILED_LOG },
      ],
      merged: null,
      breakAt: 90,
    });
    expect(report.data).toEqual({ kind: 'first-run', files: ['src/b.ts', 'src/c.ts'] });
    expect(report.allowed).toEqual([...TEST_GLOBS, 'stryker.config.json', 'src/b.ts', 'src/c.ts']);
    const md = report.markdown;
    expect(md.startsWith('# Mutation sweep failed\n')).toBe(true);
    expect(md).toContain(`[the run](${base.runUrl})`);
    expect(md).toContain('`abcdef1234`');
    expect(md).toContain('- Failed: `shard`, `merge`');
    expect(md).toContain("## Tests failed in Stryker's initial test run");
    expect(md).toContain('### Shard 2 (2 files)\n\n`src/c.ts`, `src/b.ts`\n\n```text\n');
    expect(md).toContain('### Shard 3 (1 files)');
    expect(md).not.toContain('### Shard 1');
    expect(md).toContain('deeply equal');
  });

  it('reports a low score with the files most left alive, at most TOP_FILES', () => {
    const files: Report['files'] = {};
    for (let i = 0; i < TOP_FILES + 3; i++) {
      files[`/app/src/f${String(i).padStart(2, '0')}.ts`] = {
        mutants: mutants([...Array<string>(i + 1).fill('Survived'), 'Killed']),
      };
    }
    const report = build({
      ...base,
      results: { plan: 'success', shard: 'success', merge: 'failure' },
      logs: [{ shard: 1, files: ['src/f00.ts'], log: 'fine' }],
      merged: { files },
      breakAt: 95,
      configFile: 'stryker.conf.json',
    });
    expect(report.data.kind).toBe('score');
    const top = report.data.kind === 'score' ? report.data.files : [];
    expect(top).toHaveLength(TOP_FILES);
    expect(top[0]).toMatchObject({ file: 'src/f22.ts', survived: 23, noCoverage: 0 });
    expect(report.allowed.slice(0, 3)).toEqual([...TEST_GLOBS, 'stryker.conf.json']);
    expect(report.allowed).toContain('src/f22.ts');
    expect(report.allowed).not.toContain('src/f00.ts');
    expect(report.markdown).toContain('## The score is under the gate');
    expect(report.markdown).toContain('(break: 95)');
    expect(report.markdown).toContain('| `src/f22.ts` | 23 | 0 | 4.17% |');
    expect(report.markdown).toContain(`The ${TOP_FILES} files with the most mutants left alive`);
  });

  it('says none for a missing score and break', () => {
    const report = build({
      ...base,
      results: { merge: 'failure' },
      logs: [],
      merged: { files: { 'src/a.ts': { mutants: mutants(['Ignored']) } } },
      breakAt: null,
    });
    expect(report.markdown).toContain('- Score: none (break: none)');
  });

  it('quotes the logs when nothing else fits, with no recheck to pass', () => {
    const report = build({
      ...base,
      results: { plan: 'success', shard: 'failure', merge: 'failure' },
      logs: [{ shard: 4, files: ['src/a.ts'], log: 'Initial test run timed out\n' }],
      merged: null,
      breakAt: 90,
    });
    expect(report.data).toEqual({ kind: 'other' });
    expect(report.allowed).toEqual([...TEST_GLOBS, 'stryker.config.json']);
    expect(report.markdown).toContain('### Shard 4\n\n```text\nInitial test run timed out\n```');
  });

  it('says when no shard left a log, and names no part when none is named', () => {
    const report = build({ ...base, results: {}, logs: [], merged: null, breakAt: null });
    expect(report.markdown).toContain('- Failed: none named');
    expect(report.markdown).toContain('No shard left a log (the plan may have failed).');
  });

  it('reads a passed merge with results as not a score failure', () => {
    const report = build({
      ...base,
      results: { plan: 'failure', merge: 'success' },
      logs: [],
      merged: { files: { 'src/a.ts': { mutants: mutants(['Survived']) } } },
      breakAt: 90,
    });
    expect(report.data).toEqual({ kind: 'other' });
  });
});

describe('main', () => {
  let restore: () => void;
  beforeAll(() => {
    restore = isolateGit();
  });
  afterAll(() => restore());
  afterEach(() => {
    cleanRepos();
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
  });

  const strykerConfig = { mutate: ['src/**/*.ts'], thresholds: { break: 80 } };

  function app(mutation: Record<string, unknown> = {}) {
    const out = stepOutputs();
    vi.stubEnv('GITHUB_OUTPUT', out.file);
    vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const { root } = repo({
      '.github/ci.json': JSON.stringify({ mutation }),
      'stryker.config.json': JSON.stringify(strykerConfig),
      'src/a.ts': 'a',
    });
    return { root, out };
  }

  it('reads the logs and results, writes the report and the outputs', () => {
    const { root, out } = app({ sweep: { ignoreStatic: false } });
    writeFiles(root, {
      'logs/stryker-sweep-log-1/files.txt': 'src/a.ts',
      'logs/stryker-sweep-log-1/stryker.log': 'fine',
      'logs/not-a-shard/stryker.log': 'x',
      'results.json': JSON.stringify({
        files: {
          [path.join(root, 'src/a.ts')]: {
            mutants: [{ status: 'Survived' }, { status: 'Survived', static: true }],
          },
        },
      }),
    });
    const env = { RESULTS: '{"merge":"failure"}', RUN_URL: 'https://x/runs/1', SHA: 'abc' };
    expect(main(['logs', 'results.json', 'out'], env, root)).toBe(0);
    const md = readFileSync(path.join(root, 'out/sweep-report.md'), 'utf8');
    // The static survivor is the sweep's report-only part, not Claude's.
    expect(md).toContain('| `src/a.ts` | 1 | 0 | 0.00% |');
    expect(md).toContain('(break: 80)');
    const outputs = out.read();
    expect(outputs.failed).toBe('true');
    expect(outputs.allowed.split('\n')).toEqual([...TEST_GLOBS, 'stryker.config.json', 'src/a.ts']);
    expect(outputs['refused-lines'].split('\n')).toEqual(REFUSED_LINES);
    expect(JSON.parse(outputs['recheck-data'])).toEqual({
      kind: 'score',
      files: [{ file: 'src/a.ts', survived: 1, noCoverage: 0, valid: 1, score: 0 }],
    });
  });

  it('reports with no logs and no results, and with static mutants counted', () => {
    const { root, out } = app();
    writeFiles(root, {
      'results.json': JSON.stringify({
        files: { 'src/a.ts': { mutants: [{ status: 'Survived', static: true }] } },
      }),
    });
    expect(main(['missing', 'results.json', 'out'], {}, root)).toBe(0);
    expect(JSON.parse(out.read()['recheck-data'])).toEqual({ kind: 'other' });
    expect(main(['missing', 'missing.json', 'out'], { RESULTS: '{"merge":"failure"}' }, root)).toBe(
      0,
    );
  });

  it('counts static mutants when the sweep scores them with the rest', () => {
    const { root, out } = app();
    writeFiles(root, {
      'results.json': JSON.stringify({
        files: { 'src/a.ts': { mutants: [{ status: 'Survived', static: true }] } },
      }),
    });
    expect(main(['missing', 'results.json', 'out'], { RESULTS: '{"merge":"failure"}' }, root)).toBe(
      0,
    );
    expect(JSON.parse(out.read()['recheck-data']).files[0].survived).toBe(1);
  });

  it('refuses a short command line', () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    expect(main(['logs'], {}, '/nowhere')).toBe(2);
  });
});

describe('readLogs', () => {
  afterEach(() => cleanRepos());

  it('reads each shard in order, its files split and trimmed, and a missing log as empty', () => {
    const { root } = repo({
      'l/stryker-sweep-log-10/files.txt': 'src/c.ts',
      'l/stryker-sweep-log-2/files.txt': 'src/a.ts, src/b.ts,',
      'l/stryker-sweep-log-2/stryker.log': 'log 2',
      'l/stryker-sweep-log-0/files.txt': 'x',
    });
    expect(readLogs(path.join(root, 'l'))).toEqual([
      { shard: 2, files: ['src/a.ts', 'src/b.ts'], log: 'log 2' },
      { shard: 10, files: ['src/c.ts'], log: '' },
    ]);
    expect(readLogs(path.join(root, 'none'))).toEqual([]);
  });
});
