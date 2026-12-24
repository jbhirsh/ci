import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { importOnly, runAsScript } from '../lib/test-script.ts';
import { appFindings, cli, proseProblems, repoFindings } from './check.ts';
import { trackedFiles } from './files.ts';
import { cli as selftestCli } from './selftest.ts';

const LONG = `${Array.from({ length: 21 }, () => 'word').join(' ')}.`;
const NODE_MODULES = path.resolve(import.meta.dirname, '../node_modules');

/** A throwaway checkout tracking these files, with this repo's TypeScript as the app's. */
function app(files: Record<string, string>) {
  const root = mkdtempSync(path.join(tmpdir(), 'prose-'));
  for (const [file, text] of Object.entries(files)) {
    mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
    writeFileSync(path.join(root, file), text);
  }
  const git = (...args: string[]) => execFileSync('git', ['-C', root, ...args], { stdio: 'ignore' });
  git('init', '-q');
  git('add', '.');
  symlinkSync(NODE_MODULES, path.join(root, 'node_modules'));
  return root;
}

const run = (command: typeof cli | typeof selftestCli, argv: string[], root?: string) => {
  const out: string[] = [];
  const log = (line: string) => out.push(line);
  const code = command === cli ? cli(argv, root, log) : (command as typeof selftestCli)(argv, log);
  return { code, out };
};

describe('the repo check', () => {
  it('reads the docs and the app text, and none of the files that are neither', () => {
    const line = `export const a = 'Say ${LONG}';`;
    const root = app({
      'README.md': LONG,
      'docs/a.md': LONG,
      'fixtures/a.md': LONG,
      'x/fixtures/b/a.md': LONG,
      'pull_request_template.md': LONG,
      'x/__snapshots__/a.md': LONG,
      '.github/ISSUE_TEMPLATE/feature.md': LONG,
      '.github/pull_request_template.md': LONG,
      'notes.txt': LONG,
      'src/a.ts': `\n${line}`,
      'src/b.tsx': line,
      'src/a.test.ts': line,
      'src/a.d.ts': line,
      'src/a.spec.tsx': line,
      'src/x/generated/a.ts': line,
      'src/b.tsx.txt': line,
      'x/src/a.ts': line,
      'src/__tests__/a.ts': line,
      'src/gql/a.ts': line,
      'api/a.ts': line,
      'src/a.js': line,
    });
    expect(repoFindings(root).map((f) => [f.file, f.line])).toEqual([
      ['README.md', undefined],
      ['docs/a.md', undefined],
      ['src/a.ts', 2],
      ['src/b.tsx', 1],
    ]);
  });

  it('holds app text to the length limits alone', () => {
    const root = app({ 'src/a.ts': "export const a = 'This is a very good sentence.';" });
    expect(repoFindings(root)).toEqual([]);
  });

  it('asks for no TypeScript when the app has no source', () => {
    expect(appFindings('/nowhere', [])).toEqual([]);
  });

  it('skips a tracked file that is gone, and needs no TypeScript without a src', () => {
    const root = app({ 'a b.md': 'Fine.', 'gone.md': LONG });
    rmSync(path.join(root, 'gone.md'));
    rmSync(path.join(root, 'node_modules'));
    expect(trackedFiles(root)).toEqual(['a b.md']);
    expect(repoFindings(root)).toEqual([]);
  });
});

describe('cli', () => {
  it('prints each finding with its place, and exits 1', () => {
    const root = app({ 'README.md': LONG, 'src/a.ts': `export const a = 'Say ${LONG}';` });
    const { code, out } = run(cli, [], root);
    expect(code).toBe(1);
    expect(out).toEqual([
      `README.md: "${LONG}": 21 words, over 20: cut words first, then split it or use a list`,
      `src/a.ts:1: "Say ${LONG}": 22 words, over 20: cut words first, then split it or use a list`,
      "prose: 2 to fix. The writing guide is in jbhirsh/ci's claude-rules/CLAUDE.md.",
    ]);
  });

  it('passes a clean repo', () => {
    expect(run(cli, [], app({ 'README.md': 'Fine.' }))).toEqual({ code: 0, out: ['prose: nothing to fix.'] });
  });

  it('checks only the files it is given', () => {
    const root = app({ 'bad.md': LONG, 'draft.md': 'Fine.' });
    expect(run(cli, [path.join(root, 'draft.md')], root).code).toBe(0);
    expect(run(cli, [path.join(root, 'bad.md')], root).code).toBe(1);
  });
});

describe('proseProblems', () => {
  it('lists what a text adds to the one it replaces', () => {
    expect(proseProblems(LONG)).toEqual([expect.stringMatching(/^Writing: "word .*21 words/)]);
    expect(proseProblems(LONG, LONG)).toEqual([]);
  });
});

describe('the self-test', () => {
  it('prints what it finds without judging it', () => {
    const { code, out } = run(selftestCli, [app({ 'README.md': LONG })]);
    expect(code).toBe(0);
    expect(out).toEqual(['prose: 1 to fix.', expect.stringMatching(/^ {2}README\.md: "word .*21 words/)]);
  });

  it("fails when the app can't be read", () => {
    const { code, out } = run(selftestCli, [path.join(tmpdir(), 'no-such-app')]);
    expect(code).toBe(1);
    expect(out[0]).toMatch(/^prose self-test failed: /);
  });
});

describe('node prose/check.ts', () => {
  const file = path.resolve(import.meta.dirname, 'check.ts');

  it('runs on the files named after the script, and not when imported', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    expect(await importOnly(file)).toBeUndefined();
    expect(log).not.toHaveBeenCalled();
    expect(await runAsScript(file, ['prose/action.yml'], {})).toBeTypeOf('number');
    expect(log.mock.calls.length).toBeGreaterThan(0);
    log.mockRestore();
  });
});

describe('which files the check reads', () => {
  it('asks no app for TypeScript with no app text', () => {
    expect(appFindings('/nonexistent', [])).toEqual([]);
  });

  it('knows documents and app text in the test that uses the patterns', async () => {
    vi.resetModules();
    const fresh = await import('./check.ts');
    const root = app({
      'a.md': LONG,
      'x/fixtures/a.md': LONG,
      'x/ISSUE_TEMPLATE/a.md': LONG,
      'src/a.ts': `export const a = 'Say ${LONG}';`,
      'src/__mocks__/b.ts': `export const a = 'Say ${LONG}';`,
    });
    expect(fresh.repoFindings(root).map((f) => f.file)).toEqual(['a.md', 'src/a.ts']);
  });
});

describe('an app with no app text', () => {
  it('needs no TypeScript of its own', () => {
    const root = app({ 'a.md': 'Fine.' });
    rmSync(path.join(root, 'node_modules'));
    mkdirSync(path.join(root, 'node_modules', 'typescript'), { recursive: true });
    writeFileSync(path.join(root, 'node_modules', 'typescript', 'index.js'), 'throw new Error("loaded");');
    expect(appFindings(root, [])).toEqual([]);
  });
});
