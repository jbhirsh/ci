import { writeFileSync, mkdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { isolateGit } from '../mutation/test-repo.ts';
import {
  compareKeys,
  drawGraph,
  knipConfig,
  LYCHEE_ARGS,
  main,
  parseKeys,
  RECHECK_LYCHEE_ARGS,
  recheck,
  runJscpd,
  runKnip,
  settings,
  TITLES,
} from './run.ts';
import { cli, selftest } from './selftest.ts';
import { app, cleanApps } from './test-app.ts';
import type { Deps, Spawn } from './run.ts';

let restoreGit: () => void;
beforeEach(() => {
  restoreGit = isolateGit();
});
afterEach(() => {
  restoreGit();
  cleanApps();
});

/**
 * An app holding these files (each `{}` unless given), and a package.json
 * with the `jscpd` script unless one is given.
 */
function root(files: string[] | Record<string, string> = []) {
  const given = Array.isArray(files) ? Object.fromEntries(files.map((f) => [f, '{}'])) : files;
  return app({ 'package.json': '{"scripts":{"jscpd":"jscpd"}}', ...given });
}

/**
 * Deps for main, with a spawn that answers each tool.
 */
function deps(overrides: Partial<Deps> = {}) {
  const out = { summary: [] as string[], outputs: [] as string[][] };
  const gh = vi.fn((args: string[]) =>
    args[1] === 'list' ? '[{"number":4,"title":"Dead code (weekly audit)","state":"OPEN"}]' : '',
  );
  const d: Deps = {
    root: root(['knip.jsonc']),
    env: { GITHUB_SERVER_URL: 'https://github.com', GITHUB_REPOSITORY: 'o/r', GITHUB_RUN_ID: '7' },
    spawn: () => ({
      status: 1,
      stdout: '{"issues":[{"file":"a.ts","exports":[{"name":"x"}]}]}',
      stderr: '',
    }),
    gh,
    summary: (markdown) => out.summary.push(markdown),
    setOutput: (name, value) => out.outputs.push([name, value]),
    now: new Date('2026-10-26T06:00:00Z'),
    ...overrides,
  };
  return { d, out, gh };
}

describe('knipConfig', () => {
  it("names the app's knip config, or says so", () => {
    expect(knipConfig(root(['knip.jsonc']))).toBe('knip.jsonc');
    expect(knipConfig(root(['knip.json', 'knip.jsonc']))).toBe('knip.json');
    expect(knipConfig(root())).toBe('knip’s config');
  });
});

describe('runKnip', () => {
  it("runs the app's knip, taking exit 1 as findings", () => {
    const spawn = vi.fn(() => ({ status: 1, stdout: '{"issues":[]}', stderr: '' }));
    expect(runKnip('/app', spawn)).toEqual({ issues: [] });
    expect(spawn).toHaveBeenCalledWith(
      'npx',
      ['--no-install', 'knip', '--reporter', 'json', '--no-progress'],
      '/app',
    );
  });

  it('fails when knip breaks', () => {
    expect(() => runKnip('/app', () => ({ status: 2, stdout: '', stderr: 'boom\n' }))).toThrow(
      'knip failed (exit 2): boom',
    );
  });
});

describe('runJscpd', () => {
  it("runs the app's jscpd script and reads the JSON report it wrote, whatever its exit code", () => {
    const calls: string[][] = [];
    const report = runJscpd(root(), (command, args) => {
      calls.push([command, ...args]);
      writeFileSync(
        path.join(args[args.indexOf('--output') + 1], 'jscpd-report.json'),
        '{"duplicates":[]}',
      );
      return { status: 1, stdout: '', stderr: '' };
    });
    expect(report).toEqual({ duplicates: [] });
    expect(calls[0].slice(0, 7)).toEqual([
      'npm',
      'run',
      '--silent',
      'jscpd',
      '--',
      '--reporters',
      'json',
    ]);
  });

  it('fails when jscpd wrote no report', () => {
    expect(() => runJscpd(root(), () => ({ status: 0, stdout: '', stderr: 'nope' }))).toThrow(
      'jscpd wrote no report (exit 0): nope',
    );
  });

  it.each([['{}'], ['{"scripts":{"jscpd":"jscpd --min-lines 3"}}']])(
    'fails, saying what to add, when package.json is %s',
    (pkg) => {
      const spawn = vi.fn();
      expect(() => runJscpd(root({ 'package.json': pkg }), spawn)).toThrow(
        'package.json needs the script `"jscpd": "jscpd"`',
      );
      expect(spawn).not.toHaveBeenCalled();
    },
  );
});

describe('main', () => {
  it('reports knip, sets the count and rewrites the open issue', () => {
    const { d, out, gh } = deps();
    expect(main(['knip'], d)).toBe('Dead code (weekly audit): update (#4).');
    expect(out.summary[0]).toMatch(/^## Dead code \(weekly audit\)\n\n\[knip\]/);
    expect(out.summary[0]).toContain(
      'make their file an `entry` in `knip.jsonc`: an ignore fails the audit',
    );
    expect(out.outputs).toEqual([
      ['findings', '1'],
      ['keys', '["exports a.ts x"]'],
      ['issue', '4'],
    ]);
    expect(gh.mock.calls[1][0]).toEqual(['issue', 'edit', '4', '--body-file', '-']);
  });

  it('lists suppressions above the findings, counts them, syncs the issue, then fails', () => {
    const app = root({
      'knip.jsonc': '{\n  // why\n  "ignoreDependencies": ["x"],\n}',
      'src/a.ts': '/** @public */\nexport const a = 1;\n',
    });
    const { d, out, gh } = deps({ root: app });
    expect(() => main(['knip'], d)).toThrow(
      /^knip\.jsonc and the code hide what the weekly audit should find\./,
    );
    expect(out.summary[0]).toMatch(
      /^## Dead code \(weekly audit\)\n\n### Suppressions \(2\)\n\nknip\.jsonc and the code hide/,
    );
    expect(out.summary[0]).toContain('- `knip.jsonc:3` `ignoreDependencies` (`x`): delete it.');
    expect(out.summary[0]).toContain('- `src/a.ts:1` `@public`: delete the tag.');
    expect(out.summary[0]).toContain('### Unused exports (1)');
    expect(out.outputs).toEqual([
      ['findings', '3'],
      ['keys', '["suppression","suppression","exports a.ts x"]'],
      ['issue', '4'],
    ]);
    expect(gh.mock.calls[1][0]).toEqual(['issue', 'edit', '4', '--body-file', '-']);
    expect((gh.mock.calls[1] as unknown[])[1]).toContain('### Suppressions (2)');
  });

  it('fails a dry run on a suppression too, leaving the issue alone', () => {
    const { d, gh } = deps({ root: root({ 'knip.json': '{"rules":{"exports":"off"}}' }) });
    expect(() => main(['knip', '--dry-run'], d)).toThrow(
      '- `knip.json:1` `rules` (`exports: "off"`): delete it, so knip reports every issue type at full weight.',
    );
    expect(gh).not.toHaveBeenCalled();
  });

  it("syncs the issue, then fails, on a config the scan can't read", () => {
    const { d, gh } = deps({ root: root(['knip.ts']) });
    expect(() => main(['knip'], d)).toThrow("knip.ts can't be read without running it");
    expect(gh.mock.calls[1][0]).toEqual(['issue', 'edit', '4', '--body-file', '-']);
    expect((gh.mock.calls[1] as unknown[])[1]).toMatch(
      /^### Suppressions \(1\)\n\nknip\.ts can't be read without running it/m,
    );
  });

  it('leaves the issue alone on a dry run', () => {
    const { d, gh } = deps();
    expect(main(['knip', '--dry-run'], d)).toBe(
      'Dead code (weekly audit): 1 found (dry run, issue left alone).',
    );
    expect(gh).not.toHaveBeenCalled();
  });

  it('reports jscpd, clean, closing nothing that is not open', () => {
    const { d, out } = deps({
      spawn: (_, args) => {
        writeFileSync(path.join(args[args.indexOf('--output') + 1], 'jscpd-report.json'), '{}');
        return { status: 0, stdout: '', stderr: '' };
      },
      gh: () => '[]',
    });
    expect(main(['jscpd'], d)).toBe('Duplicated code (weekly audit): none.');
    expect(out.summary[0]).toBe('## Duplicated code (weekly audit)\n\nNothing found.');
  });

  it("reports lychee from its report, if lychee didn't break", () => {
    const dir = root();
    const report = path.join(dir, 'lychee.json');
    writeFileSync(
      report,
      JSON.stringify({ error_map: { 'a.md': [{ url: 'u', status: 'gone' }] } }),
    );
    const { d, out } = deps({ gh: () => '[]' });
    expect(main(['lychee', report, '2', '--dry-run'], d)).toBe(
      `${TITLES.lychee}: 1 found (dry run, issue left alone).`,
    );
    expect(out.summary[0]).toContain('- u — gone');
    expect(() => main(['lychee', report, '1'], d)).toThrow('lychee failed (exit 1)');
    expect(() => main(['lychee'], d)).toThrow('lychee <report.json> <exit code>');
  });

  it("fails on a lychee report that has no error_map, whatever lychee's exit", () => {
    const dir = root();
    const report = path.join(dir, 'lychee.json');
    const { d } = deps({ gh: () => '[]' });
    writeFileSync(report, JSON.stringify({ broken_links: { 'a.md': [{ url: 'u' }] } }));
    expect(() => main(['lychee', report, '2', '--dry-run'], d)).toThrow('has no error_map');
    expect(() => main(['lychee', report, '0', '--dry-run'], d)).toThrow('has no error_map');
    writeFileSync(report, 'null');
    expect(() => main(['lychee', report, '0', '--dry-run'], d)).toThrow('has no error_map');
    // An unknown status (LinkedIn's 999) exits 2 with nothing in error_map.
    writeFileSync(report, JSON.stringify({ unknown: 1, error_map: {} }));
    expect(main(['lychee', report, '2', '--dry-run'], d)).toBe(
      `${TITLES.lychee}: 0 found (dry run, issue left alone).`,
    );
  });

  it('refuses an unknown check', () => {
    expect(() => main(['eslint'], deps().d)).toThrow('usage');
  });
});

describe('settings', () => {
  it('draws src by default, or the folders given', () => {
    expect(settings({})).toEqual({ graph: ['src'] });
    expect(settings({ graph: ['src', 'api'] })).toEqual({ graph: ['src', 'api'] });
  });

  it.each([[[]], ['src'], [['']], [['--output-type']], [[1]]])('refuses %j', (graph) => {
    expect(() => settings({ graph })).toThrow('audit.graph must be a list of folders');
  });
});

describe('graph', () => {
  it('draws the folders the app names, by folder and module, and the HTML report', () => {
    const app = root();
    mkdirSync(path.join(app, '.github'));
    writeFileSync(path.join(app, '.github', 'ci.json'), '{"audit":{"graph":["src","api"]}}');
    const calls = [] as string[][];
    const { d } = deps({
      root: app,
      spawn: (command, args, _cwd, input) => {
        calls.push([command, ...args]);
        return {
          status: 0,
          stdout: command === 'dot' ? `<svg>${input}</svg>` : (args.at(-1) ?? ''),
          stderr: '',
        };
      },
    });
    const out = path.join(app, 'out');
    expect(main(['graph', out], d)).toBe(
      'Architecture graph of src, api: architecture.svg, modules.svg, report.html.',
    );
    expect(calls[0]).toEqual([
      'npx',
      '--no-install',
      'depcruise',
      'src',
      'api',
      '--output-type',
      'archi',
    ]);
    expect(readFileSync(path.join(out, 'architecture.svg'), 'utf8')).toBe('<svg>archi</svg>');
    expect(readFileSync(path.join(out, 'modules.svg'), 'utf8')).toBe('<svg>dot</svg>');
    expect(readFileSync(path.join(out, 'report.html'), 'utf8')).toBe('html');
  });

  it('fails when depcruise or dot does, and needs somewhere to draw', () => {
    const { d } = deps({ spawn: () => ({ status: 1, stdout: '', stderr: 'bad rule' }) });
    expect(() => drawGraph(d.root, ['src'], path.join(d.root, 'o'), d.spawn)).toThrow(
      'depcruise archi failed (exit 1): bad rule',
    );
    expect(() => main(['graph'], d)).toThrow('graph <out dir>');
  });
});

describe('selftest', () => {
  const tools: Spawn = (_, args) => {
    if (args.includes('jscpd')) {
      writeFileSync(path.join(args[args.indexOf('--output') + 1], 'jscpd-report.json'), '{}');
    }
    return { status: 0, stdout: '{"issues":[]}', stderr: '' };
  };

  it('runs knip and jscpd dry, with the graph folders checked', () => {
    const app = root();
    mkdirSync(path.join(app, 'src'));
    expect(selftest(app, tools)).toEqual([
      'audit: the graph would draw src.',
      'audit: Dead code (weekly audit): 0 found (dry run, issue left alone).',
      'audit: Duplicated code (weekly audit): 0 found (dry run, issue left alone).',
    ]);
  });

  it('runs both checks, failing with what each found', () => {
    const app2 = root({ 'src/a.ts': '', 'knip.json': '{"ignore":["x"]}', 'package.json': '{}' });
    expect(() => selftest(app2, tools)).toThrow(
      /^knip: knip\.json hides what the weekly audit should find\.[^]*\njscpd: package\.json needs the script/,
    );
  });

  it('fails on a graph folder that is not there', () => {
    expect(() => selftest(root(), tools)).toThrow("audit.graph names what isn't there: src");
  });
});

describe('cli', () => {
  it('prints the self-test and returns its exit code', () => {
    const lines = [] as string[];
    expect(cli([root()], (l) => lines.push(l))).toBe(1);
    expect(lines.at(-1)).toBe("audit self-test failed: audit.graph names what isn't there: src");
  });
});

describe('compareKeys', () => {
  it('passes fewer findings with none new, counting repeats', () => {
    const result = compareKeys(['a', 'b', 'b'], ['b']);
    expect(result.pass).toBe(true);
    expect(result.text).toBe(
      'Findings: 3 in the audit, 1 now (2 gone).\nProved: fewer findings, and none new.',
    );
  });

  it('fails a key counted more often than before, though the total fell', () => {
    const result = compareKeys(['a', 'b', 'c'], ['b', 'b']);
    expect(result.pass).toBe(false);
    expect(result.text).toContain('New:\n- b\nNot proved: the fix added findings.');
  });

  it('fails no fewer findings', () => {
    expect(compareKeys(['a'], ['a']).text).toContain('Not proved: no fewer findings.');
    expect(compareKeys([], []).pass).toBe(false);
  });
});

describe('parseKeys', () => {
  it('reads a list of keys', () => {
    expect(parseKeys('["a b","c"]')).toEqual(['a b', 'c']);
  });

  it.each([
    [undefined, 'not JSON'],
    ['x', 'not JSON'],
    ['{}', 'a list of keys'],
    ['[1]', 'a list of keys'],
  ])('refuses %s', (text, message) => {
    expect(() => parseKeys(text)).toThrow(message);
  });
});

describe('recheck', () => {
  const knipReport = (names: string[]) =>
    JSON.stringify({ issues: [{ file: 'a.ts', exports: names.map((name) => ({ name })) }] });

  it('runs knip again, never the issue, and proves fewer findings', () => {
    const lines: string[] = [];
    const { d, gh } = deps({
      env: { RECHECK_DATA: JSON.stringify(['exports a.ts x', 'exports a.ts y']) },
      spawn: () => ({ status: 1, stdout: knipReport(['y']), stderr: '' }),
    });
    expect(recheck('knip', d, (l) => lines.push(l))).toBe(0);
    expect(gh).not.toHaveBeenCalled();
    expect(lines.at(-1)).toContain('Proved');
  });

  it('fails a new finding, and a suppression', () => {
    const lines: string[] = [];
    const { d } = deps({
      env: { RECHECK_DATA: JSON.stringify(['exports a.ts x', 'exports a.ts y']) },
      spawn: () => ({ status: 1, stdout: knipReport(['z']), stderr: '' }),
    });
    expect(recheck('knip', d, (l) => lines.push(l))).toBe(1);
    const hidden = deps({
      root: root({ 'knip.json': '{"ignore":["a.ts"]}' }),
      env: { RECHECK_DATA: '["exports a.ts x"]' },
      spawn: () => ({ status: 0, stdout: '{"issues":[]}', stderr: '' }),
    });
    expect(recheck('knip', hidden.d, (l) => lines.push(l))).toBe(1);
    expect(lines.at(-1)).toMatch(/^Not proved: /);
  });

  it('runs lychee itself on the Markdown, as the action does, and reads its report', () => {
    const calls: string[][] = [];
    const { d } = deps({
      env: { RECHECK_DATA: JSON.stringify(['a.md https://x', 'a.md https://y']) },
      spawn: (command, args) => {
        calls.push([command, ...args]);
        const report = args[args.indexOf('--output') + 1];
        writeFileSync(
          report,
          JSON.stringify({ error_map: { 'a.md': [{ url: 'https://y', status: 'x' }] } }),
        );
        return { status: 2, stdout: '', stderr: '' };
      },
    });
    expect(recheck('lychee', d, () => {})).toBe(0);
    expect(calls[0].slice(0, LYCHEE_ARGS.length + 3)).toEqual([
      'lychee',
      ...LYCHEE_ARGS,
      ...RECHECK_LYCHEE_ARGS,
    ]);
    expect(calls[0]).toContain(d.root);
    expect(calls[0].at(-1)).toBe('./**/*.md');
  });

  it("fails when lychee breaks, and holds its arguments to the action's", () => {
    const { d } = deps({
      env: { RECHECK_DATA: '["a"]' },
      spawn: () => ({ status: 1, stdout: '', stderr: '' }),
    });
    expect(() => recheck('lychee', d, () => {})).toThrow('lychee failed (exit 1)');
    const action = readFileSync(new URL('./action.yml', import.meta.url), 'utf8');
    const args = /args: >-\n([\s\S]*?)\n\s*'\.\/\*\*\/\*\.md'/.exec(action)?.[1] ?? '';
    const words = args.replace('--root-dir "${{ github.workspace }}"', '').split(/\s+/);
    expect(words.filter(Boolean)).toEqual(LYCHEE_ARGS);
  });
});

describe('main, for the weekly autofix', () => {
  it('writes the report where REPORT_DIR says', () => {
    const { d } = deps();
    const dir = path.join(d.root, 'out');
    d.env.REPORT_DIR = dir;
    main(['knip', '--dry-run'], d);
    expect(readFileSync(path.join(dir, 'audit-report.md'), 'utf8')).toMatch(
      /^# Dead code \(weekly audit\)\n\n.*`x` in `a\.ts`/s,
    );
  });

  it('names no issue when there is none, or nothing was found', () => {
    const none = deps({ gh: vi.fn((args: string[]) => (args[1] === 'list' ? '[]' : '')) });
    main(['knip'], none.d);
    expect(none.out.outputs.map(([name]) => name)).toEqual(['findings', 'keys']);
    const clean = deps({ spawn: () => ({ status: 0, stdout: '{"issues":[]}', stderr: '' }) });
    main(['knip'], clean.d);
    expect(clean.out.outputs).toEqual([
      ['findings', '0'],
      ['keys', '[]'],
    ]);
  });
});
