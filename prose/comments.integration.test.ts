import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { importOnly, runAsScript } from '../lib/test-script.ts';
import { cli, repoCommentFindings } from './comments.ts';

const words = (n: number) => Array.from({ length: n }, () => 'word').join(' ');
/** `n` words in sentences of ten, five a paragraph, so only the length cap can fail. */
const prose = (n: number) =>
  Array.from({ length: n / 10 }, (_, i) => `${words(10)}.${i % 5 === 4 ? '\n\n' : ' '}`)
    .join('')
    .trim();

/** A throwaway checkout tracking these files, with this repo's TypeScript as the app's. */
function app(files: Record<string, string>) {
  const root = mkdtempSync(path.join(tmpdir(), 'comments-'));
  for (const [file, text] of Object.entries(files)) {
    mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
    writeFileSync(path.join(root, file), text);
  }
  const git = (...args: string[]) => execFileSync('git', ['-C', root, ...args], { stdio: 'ignore' });
  git('init', '-q');
  git('add', '.');
  symlinkSync(path.resolve(import.meta.dirname, '../node_modules'), path.join(root, 'node_modules'));
  return root;
}

const LONG = `// ${words(10)}. ${words(10)}. ${words(10)}. ${words(10)}. ${words(10)}.\nconst a = 1;\nconst b = a;\n// ${words(10)}. ${words(10)}. ${words(10)}. ${words(10)}. ${words(10)}.\n`;
const SYNCED = 'tests/visual/layout-check.ts';
const files = (found: { file: string; line: number }[]) => found.map((f) => `${f.file}:${f.line}`);

describe('the repo', () => {
  it('leaves out synced files in an app, but not where they are synced from', () => {
    expect(files(repoCommentFindings(app({ 'a.ts': LONG, [SYNCED]: LONG })))).toEqual(['a.ts:4']);
    const ci = app({ [SYNCED]: LONG, 'sync/manifest.json': '{}' });
    expect(files(repoCommentFindings(ci))).toEqual([`${SYNCED}:4`]);
  });

  it('reads only the files and folders asked for', () => {
    const root = app({ 'a.ts': LONG, 'x/b.ts': LONG, 'xy/c.ts': LONG });
    expect(files(repoCommentFindings(root, ['x']))).toEqual(['x/b.ts:4']);
    expect(files(repoCommentFindings(root, ['a.ts']))).toEqual(['a.ts:4']);
  });

  it('prints each finding and exits 1, or says there is nothing', () => {
    const out: string[] = [];
    const log = (line: string) => out.push(line);
    expect(cli(['./a.ts'], app({ 'a.ts': LONG }), log)).toBe(1);
    expect(out[0]).toMatch(/^a\.ts:4: .*a comment of 50 words/);
    expect(out[1]).toBe('comments: 1 to fix.');
    expect(cli([], app({ 'a.ts': 'const a = 1;\n' }), log)).toBe(0);
    expect(out.at(-1)).toBe('comments: nothing to fix.');
  });
});

describe('what reads and finds', () => {
  it('reads no file it has no comments for', () => {
    const long = `# ${prose(50)}\n`;
    expect(repoCommentFindings(app({ 'a.md': long, 'x/fixtures/a.yml': long }))).toEqual([]);
  });

  it('runs as a command', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    const file = path.resolve(import.meta.dirname, 'comments.ts');
    expect(await importOnly(file)).toBeUndefined();
    expect(await runAsScript(file, ['prose/files.ts'], {})).toBe(0);
    expect(log.mock.calls).toEqual([['comments: nothing to fix.']]);
    log.mockRestore();
  });
});

describe('the rest of the edges', () => {
  it('reads any of the paths asked for', () => {
    const root = app({ 'a.ts': LONG, 'x/b.ts': LONG });
    expect(files(repoCommentFindings(root, ['a.ts', 'x']))).toEqual(['a.ts:4', 'x/b.ts:4']);
  });

  it('reads no comments in a document', () => {
    expect(repoCommentFindings(app({ 'a.md': `# ${words(60)}\n` }))).toEqual([]);
  });
});

describe('look-alikes', () => {
  it('reads the whole app from the command line with no argument', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    const file = path.resolve(import.meta.dirname, 'comments.ts');
    expect(await runAsScript(file, [], { APP_ROOT: app({ 'a.ts': LONG }) })).toBe(1);
    log.mockRestore();
  });
});
