import { rmSync } from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { isolateGit } from '../mutation/test-repo.ts';
import { cli, readKnipConfig, suppressions } from './suppressions.ts';
import { app, cleanApps } from './test-app.ts';

let restoreGit: () => void;
beforeEach(() => {
  restoreGit = isolateGit();
});
afterEach(() => {
  restoreGit();
  cleanApps();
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

describe('suppressions', () => {
  it("lists the config's, with their lines, then the code's, by file and tag", () => {
    const root = app({
      'package.json':
        '{\n  "name": "x",\n  "knip": {\n    "ignoreFiles": ["a"],\n    "workspaces": {\n      "w": { "ignore": ["b"] }\n    }\n  }\n}',
      'src/a.ts': '/** @public */\nexport const a = 1;\n/** @public */\nexport const b = 1;\n',
      'src/b.css': '/* @public */',
      'README.md': '@public',
    });
    const found = suppressions(root);
    expect(found.config).toBe('package.json');
    expect(found.list.map((s) => `${s.file}:${s.lines.join(',')} ${s.option}`)).toEqual([
      'package.json:4 ignoreFiles',
      'package.json:6 workspaces.w.ignore',
      'src/a.ts:1,3 @public',
    ]);
  });

  it('finds nothing in a clean app, and skips a tracked file since deleted', () => {
    const root = app({ 'knip.jsonc': '{ "entry": ["a.ts"] }', 'a.ts': '// fine\n' });
    rmSync(path.join(root, 'a.ts'));
    expect(suppressions(root)).toEqual({ config: 'knip.jsonc', list: [] });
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
