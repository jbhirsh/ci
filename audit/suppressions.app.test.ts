import { beforeEach, describe, expect, it, vi } from 'vitest';
import ts from 'typescript';
import { unitApp as app } from './test-app.ts';

vi.mock('node:child_process', async () => (await import('../lib/test-programs.ts')).childProcess);

// Loaded afresh for each test, or Stryker would miss changes to its constants.
let cli: (typeof import('./suppressions.ts'))['cli'];
let readKnipConfig: (typeof import('./suppressions.ts'))['readKnipConfig'];
let suppressions: (typeof import('./suppressions.ts'))['suppressions'];
beforeEach(async () => {
  vi.resetModules();
  ({ cli, readKnipConfig, suppressions } = await import('./suppressions.ts'));
});

describe('readKnipConfig', () => {
  it('reads the first of knip’s locations, else package.json’s knip key, else none', () => {
    expect(readKnipConfig(app({ 'knip.json': '{"a":1}', 'knip.jsonc': '{"b":2}' }))?.config).toEqual({ a: 1 });
    expect(readKnipConfig(app({ 'package.json': '{"knip":{"entry":[]}}' }))).toMatchObject({
      file: 'package.json',
      keys: ['knip'],
      config: { entry: [] },
    });
    expect(readKnipConfig(app({ 'package.json': '{}' }))).toBeNull();
    expect(readKnipConfig(app({ 'a.txt': '' }))).toBeNull();
  });

  it('refuses a config it would have to run, and names one that does not parse', () => {
    expect(() => readKnipConfig(app({ 'knip.ts': 'export default {}' }))).toThrow(
      "knip.ts can't be read without running it, so the audit can't check what it hides: move the config to knip.jsonc.",
    );
    expect(() => readKnipConfig(app({ 'knip.jsonc': '{ nope' }))).toThrow(/^knip.jsonc doesn't parse: /);
  });
});

describe('cli', () => {
  it('passes a clean app, saying so', () => {
    const lines = [] as string[];
    expect(cli([], app({ 'knip.json': '{}' }), (l) => lines.push(l))).toBe(0);
    expect(lines).toEqual(['No knip suppressions in knip.json or the code.']);
  });

  it('fails one with a suppression, annotating when asked', () => {
    const root = app({ 'knip.json': '{\n"ignore": ["x"]\n}' });
    const lines = [] as string[];
    expect(cli(['--annotate'], root, (l) => lines.push(l))).toBe(1);
    expect(lines[0]).toMatch(/^::error file=knip.json,line=2::ignore hides knip findings: /);
    expect(lines[1]).toMatch(/^knip.json hides what the weekly audit should find\./);
    expect(cli([], root, () => {})).toBe(1);
  });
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

describe('cli, annotating', () => {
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
