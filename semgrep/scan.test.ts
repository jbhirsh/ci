import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { runAsScript, stepOutputs } from '../lib/test-script.ts';
import { allowedGlobs, EXCLUDED_RULES, main, missingPaths, semgrepArgs, settings } from './scan.ts';
import { cli, NOSEM, nosemFiles, selftest } from './selftest.ts';
import { cleanRepos, isolateGit, repo } from '../mutation/test-repo.ts';

function app(semgrep: unknown) {
  const root = mkdtempSync(path.join(tmpdir(), 'semgrep-'));
  mkdirSync(path.join(root, '.github'));
  mkdirSync(path.join(root, 'src'));
  writeFileSync(path.join(root, '.github', 'ci.json'), JSON.stringify({ semgrep }));
  return root;
}

describe('settings', () => {
  it('defaults to the whole tree', () => {
    expect(settings({})).toEqual({ paths: [] });
  });

  it('takes a list of paths in the checkout', () => {
    expect(settings({ paths: ['src', 'index.ts'] })).toEqual({ paths: ['src', 'index.ts'] });
  });

  it.each([['src'], [['']], [[3]], [['/etc']], [['../x']], [['a/../../b']]])(
    'refuses %j',
    (paths) => {
      expect(() => settings({ paths })).toThrow(/semgrep\.paths/);
    },
  );
});

describe('semgrepArgs', () => {
  it('scans with the registry rules, failing on findings, minus the shared allowlist', () => {
    const args = semgrepArgs({ paths: [] });
    expect(args.slice(0, 5)).toEqual(['scan', '--config', 'auto', '--error', '--disable-nosem']);
    expect(args.some((a) => a.startsWith('--json-output'))).toBe(false);
    expect(args.filter((a) => a === '--exclude-rule')).toHaveLength(EXCLUDED_RULES.length);
    expect(args.at(-1)).toBe('.');
  });

  it('writes its JSON too when given a file', () => {
    expect(semgrepArgs({ paths: [] }, '/r/s.json')).toContain('--json-output=/r/s.json');
  });

  it('scans only the paths given', () => {
    expect(semgrepArgs({ paths: ['src', 'modules'] }).slice(-2)).toEqual(['src', 'modules']);
  });
});

describe('allowedGlobs', () => {
  it('allows the whole tree when it scans the whole tree', () => {
    expect(allowedGlobs({ paths: [] })).toEqual(['**']);
    expect(allowedGlobs({ paths: ['.', './'] })).toEqual(['**', '**']);
  });

  it('allows each path scanned, and what is under it', () => {
    expect(allowedGlobs({ paths: ['./src/', 'index.ts', 'a\\b'] })).toEqual([
      'src',
      'src/**',
      'index.ts',
      'index.ts/**',
      'a/b',
      'a/b/**',
    ]);
  });
});

describe('missingPaths', () => {
  it('names the paths that are not there', () => {
    expect(missingPaths({ paths: ['src', 'gone'] }, app({}))).toEqual(['gone']);
  });
});

describe('selftest', () => {
  it('prints the command for good settings', () => {
    expect(selftest(app({ paths: ['src'] }))[0]).toMatch(
      /^semgrep: would run semgrep scan .* src$/,
    );
  });

  it('fails on a path that is not there', () => {
    expect(() => selftest(app({ paths: ['nope'] }))).toThrow('nope');
  });
});

describe('nosemFiles', () => {
  let restore: () => void;
  beforeAll(() => {
    restore = isolateGit();
  });
  afterAll(() => {
    cleanRepos();
    restore();
  });

  it('names the tracked files with a nosemgrep comment, and the self-test warns of them', () => {
    const { root } = repo({
      '.github/ci.json': '{}',
      'a.ts': 'x(); // nosemgrep: rule',
      'b.py': 'x()  # nosem',
      'c.ts': 'const nosemgrep = 1;',
      'd.md': 'say nosemgrep here',
    });
    expect(nosemFiles(root)).toEqual(['a.ts', 'b.py']);
    expect(selftest(root)).toContain('semgrep: warn: a.ts has a nosemgrep comment, ignored');
  });

  it('finds none outside a repository', () => {
    expect(nosemFiles(app({}))).toEqual([]);
  });

  it.each(['/* nosemgrep */', '<!-- nosemgrep -->', '//nosem'])('takes %s as one', (line) => {
    expect(NOSEM.test(line)).toBe(true);
  });
});

describe('main', () => {
  afterEach(() => vi.unstubAllEnvs());

  it("runs semgrep in the app's checkout and passes on its exit code", () => {
    const root = app({ paths: ['src'] });
    const calls: [string, string[], string][] = [];
    expect(main(root, (command, args, cwd) => (calls.push([command, args, cwd]), 1))).toBe(1);
    expect(calls[0][0]).toBe('semgrep');
    expect(calls[0][1].at(-1)).toBe('src');
    expect(calls[0][2]).toBe(root);
    expect(main(root, () => null)).toBe(1);
    expect(main(root, () => 0)).toBe(0);
  });

  it("writes the report and the findings' count from Semgrep's JSON", () => {
    const root = app({});
    const out = stepOutputs();
    vi.stubEnv('GITHUB_OUTPUT', out.file);
    const env = {
      REPORT_DIR: 'out',
      GITHUB_REPOSITORY: 'o/r',
      GITHUB_RUN_ID: '5',
      GITHUB_SHA: 'abcdef1234567',
    };
    const json = {
      results: [
        { check_id: 'rule.x', path: 'src/a.ts', start: { line: 3 }, extra: { message: 'm' } },
      ],
      errors: [],
    };
    const run = (_c: string, args: string[]) => {
      const file = args.find((a) => a.startsWith('--json-output='))?.split('=')[1] ?? '';
      writeFileSync(file, JSON.stringify(json));
      return 1;
    };
    expect(main(root, run, () => {}, env)).toBe(1);
    expect(out.read()).toEqual({ findings: '1', allowed: '**' });
    const report = readFileSync(path.join(root, 'out', 'semgrep-report.md'), 'utf8');
    expect(report).toContain('[the run](https://github.com/o/r/actions/runs/5)');
    expect(report).toContain('| `rule.x` | `src/a.ts` | 3 | m |');
  });

  it('counts no findings, and writes no report, when Semgrep left no JSON', () => {
    const root = app({});
    const out = stepOutputs();
    vi.stubEnv('GITHUB_OUTPUT', out.file);
    expect(
      main(
        root,
        () => 2,
        () => {},
        {},
      ),
    ).toBe(2);
    expect(out.read()).toEqual({ findings: '0', allowed: '**' });
    expect(existsSync(path.join(root, 'reports', 'semgrep-report.md'))).toBe(false);
  });

  it('fails without running semgrep when a path is missing', () => {
    const lines = [] as string[];
    const run = () => 0;
    expect(main(app({ paths: ['gone'] }), run, (l) => lines.push(l))).toBe(1);
    expect(lines[0]).toContain("names what isn't there: gone");
  });
});

describe('cli', () => {
  it('prints the self-test and returns its exit code', () => {
    const lines = [] as string[];
    expect(cli([app({})], (l) => lines.push(l))).toBe(0);
    expect(cli([app({ paths: ['gone'] })], (l) => lines.push(l))).toBe(1);
    expect(lines.at(-1)).toMatch(/^semgrep self-test failed: .*gone/);
  });
});

describe('scan.ts, run in this process', () => {
  const script = fileURLToPath(new URL('./scan.ts', import.meta.url));

  /** A folder with a semgrep first on PATH that notes where it ran and with what, and exits `code`. */
  function fakeSemgrep(code: number) {
    const bin = mkdtempSync(path.join(tmpdir(), 'bin-'));
    const log = path.join(bin, 'calls.log');
    writeFileSync(
      path.join(bin, 'semgrep'),
      `#!/bin/sh\necho "$PWD $@" >> '${log}'\nexit ${code}\n`,
    );
    chmodSync(path.join(bin, 'semgrep'), 0o755);
    return { bin, log };
  }

  it('runs semgrep in the app’s checkout, and exits with its code', async () => {
    const { bin, log } = fakeSemgrep(3);
    const root = app({ paths: ['src'] });
    expect(await runAsScript(script, [], { PATH: bin, APP_ROOT: root })).toBe(3);
    expect(readFileSync(log, 'utf8')).toBe(
      `${root} ${semgrepArgs({ paths: ['src'] }, path.join(root, 'reports', 'semgrep.json')).join(' ')}\n`,
    );
  });

  it('fails for a semgrep that is not there, rather than passing for want of one', async () => {
    const empty = mkdtempSync(path.join(tmpdir(), 'bin-'));
    await expect(runAsScript(script, [], { PATH: empty, APP_ROOT: app({}) })).rejects.toThrow(
      /ENOENT/,
    );
  });
});
