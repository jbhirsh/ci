import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import ts from 'typescript';
import { isolateGit } from '../mutation/test-repo.ts';
import { app, cleanApps } from './test-app.ts';

// Loaded afresh for each test, or Stryker would miss changes to its constants.
let cli: (typeof import('./suppressions.ts'))['cli'];
let readKnipConfig: (typeof import('./suppressions.ts'))['readKnipConfig'];
let suppressions: (typeof import('./suppressions.ts'))['suppressions'];
beforeEach(async () => {
  vi.resetModules();
  ({ cli, readKnipConfig, suppressions } = await import('./suppressions.ts'));
});

let restoreGit: () => void;
beforeEach(() => {
  restoreGit = isolateGit();
});
afterEach(() => {
  restoreGit();
  cleanApps();
});

describe('readKnipConfig, a config that does not parse', () => {
  it('names the file and keeps the parse error as its cause', () => {
    const root = app({ 'knip.json': '{ nope' });
    let error: unknown;
    try {
      readKnipConfig(root);
    } catch (e) {
      error = e;
    }
    expect((error as Error).message).toMatch(/^knip\.json doesn't parse: /);
    expect((error as Error).cause).toBeInstanceOf(Error);
  });
});

describe('suppressions, on what it reads', () => {
  it('does not load TypeScript when no file is source', () => {
    const calls: number[] = [];
    const root = app({ 'knip.json': '{}', 'README.md': '# x' });
    const found = suppressions(root, {
      typescript: () => {
        calls.push(1);
        return ts;
      },
    });
    expect(found.list).toEqual([]);
    expect(calls).toEqual([]);
  });
  it('reads a file only when its name ends in a source extension', () => {
    const root = app({
      'knip.json': '{}',
      'notes.js.md': '/* @public */',
      'a.ts': '/* @public */\nexport const a = 1;',
    });
    const found = suppressions(root, { typescript: () => ts });
    expect(found.list.map((s) => s.file)).toEqual(['a.ts']);
  });
});

describe('cli', () => {
  it('prints annotations only with --annotate', () => {
    const root = app({ 'knip.json': '{"ignore":["a"]}' });
    const plain: string[] = [];
    expect(cli([], root, (l) => plain.push(l))).toBe(1);
    expect(plain.some((l) => l.startsWith('::error'))).toBe(false);
    const annotated: string[] = [];
    expect(cli(['--annotate'], root, (l) => annotated.push(l))).toBe(1);
    expect(annotated.some((l) => l.startsWith('::error'))).toBe(true);
  });
});
