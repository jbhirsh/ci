import { rmSync } from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { isolateGit } from '../mutation/test-repo.ts';
import { suppressions } from './suppressions.ts';
import { app, cleanApps } from './test-app.ts';

let restoreGit: () => void;
beforeEach(() => {
  restoreGit = isolateGit();
});
afterEach(() => {
  restoreGit();
  cleanApps();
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
