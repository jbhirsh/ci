import { existsSync, readFileSync, writeFileSync, chmodSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { isolateGit } from '../mutation/test-repo.ts';
import { runAsScript, stepOutputs } from '../lib/test-script.ts';
import { drawGraph, main, parseKeys, recheck, runJscpd, runKnip, settings, spawn } from './run.ts';
import { app, cleanApps } from './test-app.ts';
import type { Deps } from './run.ts';

let restoreGit: () => void;
beforeEach(() => {
  restoreGit = isolateGit();
});
afterEach(() => {
  restoreGit();
  cleanApps();
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

const root = (files: Record<string, string> = {}) =>
  app({ 'package.json': '{"scripts":{"jscpd":"jscpd"}}', 'knip.jsonc': '{}', ...files });

function deps(overrides: Partial<Deps> = {}) {
  const summaries: string[] = [];
  const gh = vi.fn((args: string[]) =>
    args[1] === 'list' ? '[{"number":4,"title":"Dead code (weekly audit)","state":"OPEN"}]' : '',
  );
  const d: Deps = {
    root: root(),
    env: { GITHUB_SERVER_URL: 'https://github.com', GITHUB_REPOSITORY: 'o/r', GITHUB_RUN_ID: '7' },
    spawn: () => ({ status: 0, stdout: '{"issues":[]}', stderr: '' }),
    gh,
    summary: (markdown) => summaries.push(markdown),
    setOutput: () => {},
    now: new Date('2026-10-26T06:45:12Z'),
    ...overrides,
  };
  return { d, summaries, gh };
}

describe('settings', () => {
  it('refuses a graph with any entry that is not a plain folder name', () => {
    for (const graph of [
      ['src', 5],
      ['src', ''],
      ['src', '-x'],
      ['ok', null],
    ]) {
      expect(() => settings({ graph })).toThrow('audit.graph must be a list of folders');
    }
    expect(settings({ graph: ['a', 'b'] })).toEqual({ graph: ['a', 'b'] });
  });
});

describe('error messages trim the tool stderr', () => {
  it('knip', () => {
    expect(() => runKnip(root(), () => ({ status: 3, stdout: '', stderr: '\n bad \n' }))).toThrow(
      /^knip failed \(exit 3\): bad$/,
    );
  });

  it('jscpd', () => {
    expect(() => runJscpd(root(), () => ({ status: 2, stdout: '', stderr: ' nope\n' }))).toThrow(
      /^jscpd wrote no report \(exit 2\): nope$/,
    );
  });

  it('depcruise and dot', () => {
    const out = path.join(root(), 'o');
    expect(() =>
      drawGraph('/', ['src'], out, () => ({ status: 1, stdout: '', stderr: '\n bad rule \n' })),
    ).toThrow(/^depcruise archi failed \(exit 1\): bad rule$/);
    expect(() =>
      drawGraph('/', ['src'], out, (command) => ({
        status: command === 'dot' ? 4 : 0,
        stdout: 'x',
        stderr: ' no dot\n',
      })),
    ).toThrow(/^dot failed \(exit 4\): no dot$/);
  });
});

describe('runJscpd cleans up', () => {
  const outOf = (args: string[]) => args[args.indexOf('--output') + 1]!;

  it('removes its output folder after a report, and after a failure', () => {
    let seen = '';
    const report = JSON.stringify({ duplicates: [], statistics: {} });
    runJscpd(root(), (_c, args) => {
      seen = outOf(args);
      writeFileSync(path.join(seen, 'jscpd-report.json'), report);
      return { status: 0, stdout: '', stderr: '' };
    });
    expect(seen).not.toBe('');
    expect(existsSync(seen)).toBe(false);
    expect(() =>
      runJscpd(root(), (_c, args) => {
        seen = outOf(args);
        writeFileSync(path.join(seen, 'leftover'), 'x');
        return { status: 1, stdout: '', stderr: '' };
      }),
    ).toThrow('wrote no report');
    expect(existsSync(seen)).toBe(false);
  });
});

describe('runJscpd when its folder is gone', () => {
  it('still reports that jscpd wrote no report', () => {
    expect(() =>
      runJscpd(root(), (_c, args) => {
        rmSync(args[args.indexOf('--output') + 1]!, { recursive: true, force: true });
        return { status: 1, stdout: '', stderr: 'x' };
      }),
    ).toThrow(/^jscpd wrote no report/);
  });
});

describe('drawGraph', () => {
  it('makes missing parent folders, and pipes each cruise into dot as svg', () => {
    const calls: string[][] = [];
    const out = path.join(root(), 'a', 'b', 'c');
    drawGraph('/', ['src'], out, (command, args) => {
      calls.push([command, ...args]);
      return { status: 0, stdout: 'x', stderr: '' };
    });
    expect(existsSync(path.join(out, 'report.html'))).toBe(true);
    expect(calls.filter(([c]) => c === 'npx').map((c) => c.slice(3))).toEqual([
      ['src', '--output-type', 'archi'],
      ['src', '--exclude', '^node_modules', '--output-type', 'dot'],
      ['src', '--output-type', 'html'],
    ]);
    expect(calls.filter(([c]) => c === 'dot')).toEqual([
      ['dot', '-Tsvg'],
      ['dot', '-Tsvg'],
    ]);
  });
});

describe('spawn', () => {
  it('returns status, stdout and stderr, and passes input on', () => {
    const run = spawn(
      process.execPath,
      ['-e', 'process.stdin.pipe(process.stdout);process.stderr.write("e");process.exitCode=3'],
      process.cwd(),
      'in',
    );
    expect(run).toEqual({ status: 3, stdout: 'in', stderr: 'e' });
  });

  it('holds output well past the default buffer', () => {
    const run = spawn(
      process.execPath,
      ['-e', 'process.stdout.write("x".repeat(3e6))'],
      process.cwd(),
    );
    expect(run.status).toBe(0);
    expect(run.stdout).toHaveLength(3e6);
  });

  it('throws when the command cannot start', () => {
    expect(() => spawn('definitely-not-a-command-xyz', [], process.cwd())).toThrow(/ENOENT/);
  });
});

describe('main', () => {
  it('takes --dry-run anywhere, even before the check', () => {
    const { d, gh } = deps();
    expect(main(['--dry-run', 'knip'], d)).toBe(
      'Dead code (weekly audit): 0 found (dry run, issue left alone).',
    );
    expect(gh).not.toHaveBeenCalled();
  });

  it('puts the suppression heading alone when the scan found nothing else', () => {
    const { d, summaries } = deps({
      root: app({ 'package.json': '{}', 'knip.ts': 'export default {};' }),
    });
    let message = '';
    try {
      main(['knip', '--dry-run'], d);
    } catch (error) {
      message = (error as Error).message;
    }
    expect(message).toContain("knip.ts can't be read");
    expect(summaries[0]).toBe(`## Dead code (weekly audit)\n\n### Suppressions (1)\n\n${message}`);
  });

  it('dates the closing comment by day, not time', () => {
    const { d, gh } = deps();
    main(['knip'], d);
    const close = gh.mock.calls.find((c) => c[0][1] === 'close')![0];
    expect(close.at(-1)).toBe(
      'The 2026-10-26 weekly audit found nothing, so this is resolved: https://github.com/o/r/actions/runs/7',
    );
  });

  it('needs the exit code as well as the report for lychee', () => {
    const dir = root();
    const report = path.join(dir, 'l.json');
    writeFileSync(report, '{"error_map":{}}');
    const { d } = deps();
    expect(() => main(['lychee', report], d)).toThrow('lychee <report.json> <exit code>');
    expect(() => main(['lychee', '', '0'], d)).toThrow('lychee <report.json> <exit code>');
  });

  it('reads a lychee report that is not an object as one with no error_map', () => {
    const dir = root();
    const report = path.join(dir, 'l.json');
    writeFileSync(report, '5');
    expect(() => main(['lychee', report, '0', '--dry-run'], deps().d)).toThrow('has no error_map');
    writeFileSync(report, '"text"');
    expect(() => main(['lychee', report, '0', '--dry-run'], deps().d)).toThrow('has no error_map');
  });
});

describe('the default dependencies', () => {
  it('read the app from APP_ROOT, the process environment, and write the outputs and summary', () => {
    const dir = root();
    const report = path.join(dir, 'l.json');
    writeFileSync(report, '{"error_map":{}}');
    const out = stepOutputs();
    const summaryFile = path.join(mkdtempSync(path.join(tmpdir(), 'sum-')), 's.md');
    vi.stubEnv('GITHUB_OUTPUT', out.file);
    vi.stubEnv('GITHUB_STEP_SUMMARY', summaryFile);
    vi.stubEnv('APP_ROOT', dir);
    expect(main(['lychee', report, '0', '--dry-run'])).toBe(
      'Broken links (weekly audit): 0 found (dry run, issue left alone).',
    );
    expect(out.read()).toEqual({ findings: '0', keys: '[]' });
    expect(readFileSync(summaryFile, 'utf8')).toContain('## Broken links (weekly audit)');
  });

  it('call gh with the body on stdin, and the run link from the environment', () => {
    const dir = root();
    const report = path.join(dir, 'l.json');
    writeFileSync(
      report,
      JSON.stringify({ error_map: { 'a.md': [{ url: 'https://x.example/', status: 'gone' }] } }),
    );
    const bin = mkdtempSync(path.join(tmpdir(), 'ghbin-'));
    const log = path.join(bin, 'log');
    writeFileSync(
      path.join(bin, 'gh'),
      `#!/bin/sh\necho "ARGS $*" >> '${log}'\nif [ "$1 $2" = "issue list" ]; then echo '[]'; else cat >> '${log}'; fi\n`,
    );
    chmodSync(path.join(bin, 'gh'), 0o755);
    const out = stepOutputs();
    vi.stubEnv('GITHUB_OUTPUT', out.file);
    vi.stubEnv('GITHUB_STEP_SUMMARY', path.join(bin, 'sum'));
    vi.stubEnv('APP_ROOT', dir);
    vi.stubEnv('PATH', `${bin}:${process.env.PATH}`);
    vi.stubEnv('GITHUB_SERVER_URL', 'https://gh.example');
    vi.stubEnv('GITHUB_REPOSITORY', 'o/r');
    vi.stubEnv('GITHUB_RUN_ID', '55');
    expect(main(['lychee', report, '2'])).toMatch(/^Broken links \(weekly audit\): create/);
    const text = readFileSync(log, 'utf8');
    expect(text).toContain('https://x.example/');
    expect(text).toContain('https://gh.example/o/r/actions/runs/55');
  });
});

describe('parseKeys', () => {
  it('refuses a list with any entry that is not a key', () => {
    expect(() => parseKeys('["a",1]')).toThrow('RECHECK_DATA must be a list of keys');
    expect(parseKeys('["a","b"]')).toEqual(['a', 'b']);
  });
});

describe('recheck, around lychee', () => {
  it('runs lychee only for lychee, and clears its report folder after', () => {
    const calls: string[] = [];
    const { d } = deps({
      env: { RECHECK_DATA: '["a.md https://x"]' },
      spawn: (command, args) => {
        calls.push(command);
        if (command === 'lychee') {
          writeFileSync(args[args.indexOf('--output') + 1], '{"error_map":{}}');
          reports.push(args[args.indexOf('--output') + 1]);
        }
        return { status: 0, stdout: '{"issues":[]}', stderr: '' };
      },
    });
    const reports: string[] = [];
    expect(recheck('knip', d, () => {})).toBe(0);
    expect(calls).not.toContain('lychee');
    expect(recheck('lychee', d, () => {})).toBe(0);
    expect(reports).toHaveLength(1);
    expect(existsSync(reports[0])).toBe(false);
    expect(existsSync(path.dirname(reports[0]))).toBe(false);
  });
});

describe('main, REPORT_DIR', () => {
  it('makes the report folder with its missing parents', () => {
    const { d } = deps();
    const dir = path.join(d.root, 'a', 'b', 'out');
    d.env.REPORT_DIR = dir;
    main(['knip', '--dry-run'], d);
    expect(existsSync(path.join(dir, 'audit-report.md'))).toBe(true);
  });
});

describe('the command line', () => {
  const FILE = path.join(import.meta.dirname, 'run.ts');
  function env(extra: Record<string, string>) {
    const bin = mkdtempSync(path.join(tmpdir(), 'fake-bin-'));
    writeFileSync(path.join(bin, 'npx'), '#!/bin/sh\necho \'{"issues":[]}\'\n');
    chmodSync(path.join(bin, 'npx'), 0o755);
    return {
      PATH: `${bin}:/usr/bin:/bin`,
      APP_ROOT: root(),
      GITHUB_REPOSITORY: 'o/r',
      ...extra,
    };
  }

  it('rechecks with "recheck <check>", reading RECHECK_DATA', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    const code = await runAsScript(FILE, ['recheck', 'knip'], env({ RECHECK_DATA: '["x"]' }));
    expect(code).toBe(0);
    expect(log).toHaveBeenCalledWith(expect.stringContaining('Findings: 1 in the audit, 0 now'));
  });

  it('runs a check with the arguments after the script', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    const out = stepOutputs();
    const code = await runAsScript(
      FILE,
      ['knip', '--dry-run'],
      env({ GITHUB_OUTPUT: out.file, GITHUB_STEP_SUMMARY: path.join(tmpdir(), 'summary.md') }),
    );
    expect(code).toBe(0);
    expect(log).toHaveBeenCalledWith(
      'Dead code (weekly audit): 0 found (dry run, issue left alone).',
    );
  });
});
