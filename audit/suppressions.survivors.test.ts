import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import ts from 'typescript';
import { isolateGit } from '../mutation/test-repo.ts';
import { app, cleanApps } from './test-app.ts';

// Loaded afresh for each test, or Stryker would miss changes to its constants.
let cli: (typeof import('./suppressions.ts'))['cli'];
let keyLines: (typeof import('./suppressions.ts'))['keyLines'];
let knipSuppressions: (typeof import('./suppressions.ts'))['knipSuppressions'];
let readKnipConfig: (typeof import('./suppressions.ts'))['readKnipConfig'];
let suppressions: (typeof import('./suppressions.ts'))['suppressions'];
let suppressionsMessage: (typeof import('./suppressions.ts'))['suppressionsMessage'];
let suppressionTags: (typeof import('./suppressions.ts'))['suppressionTags'];
beforeEach(async () => {
  vi.resetModules();
  ({ cli, keyLines, knipSuppressions, readKnipConfig, suppressions, suppressionsMessage, suppressionTags } =
    await import('./suppressions.ts'));
});

let restoreGit: () => void;
beforeEach(() => {
  restoreGit = isolateGit();
});
afterEach(() => {
  restoreGit();
  cleanApps();
});

describe('knipSuppressions, workspaces that are no object', () => {
  it('reads none from null, a string or a list', () => {
    expect(knipSuppressions({ workspaces: null })).toEqual([]);
    expect(knipSuppressions({ workspaces: 'a' })).toEqual([]);
    expect(knipSuppressions({ workspaces: [{ ignore: ['a'] }] })).toEqual([]);
  });
});

describe('suppressionTags, which comments count', () => {
  it('skips a block comment that is the text of a JSX element, even at its very start', () => {
    expect(suppressionTags('const a = <div>/* @public */</div>;', ts, 'a.tsx')).toEqual([]);
    expect(suppressionTags('const a = (\n  <div>\n    // @public\n  </div>\n);', ts, 'a.tsx')).toEqual([]);
    expect(suppressionTags('/* @public */\nconst a = 1;', ts, 'a.tsx')).toEqual([{ tag: '@public', line: 1 }]);
  });
  it('reads a tag in a file with nodes that have no comments, and ends it at the comment', () => {
    const text = 'const a = 1;\nconst b = 2;\n/* @beta */ const c = "@public";\n';
    expect(suppressionTags(text, ts)).toEqual([{ tag: '@beta', line: 3 }]);
  });
  it('reads the tags of one comment on their own lines', () => {
    expect(suppressionTags('/**\n * @alias\n * @public x\n */\nexport const a = 1;', ts)).toEqual([
      { tag: '@alias', line: 2 },
      { tag: '@public', line: 3 },
    ]);
  });
  it('reads only a tag a comment holds whole, to its end', () => {
    expect(suppressionTags('/* @pub */ // @public\n', ts)).toEqual([]);
  });
});

describe('keyLines, on edges', () => {
  it('ends a comment of `/*/` only at a later `*/`', () => {
    expect(keyLines('{ /*/ "x": 1 }').size).toBe(0);
    expect(keyLines('{ /*/ */ "x": 1 }').get('x')).toBe(1);
  });
  it('counts the newline after a block comment once', () => {
    expect(keyLines('{/* c */\n"a":1}').get('a')).toBe(2);
    expect(keyLines('{/* c\n */\n"a":1}').get('a')).toBe(3);
  });
  it('ends a line comment at its newline, or at the end of the text', () => {
    expect(keyLines('{ // c\n"a":1}').get('a')).toBe(2);
    expect(keyLines('{"a":1} // end').get('a')).toBe(1);
  });
  it('reads a key with escapes, and a string cut off by the end', () => {
    expect(keyLines('{"a\\"b":1}').get('a"b')).toBe(1);
    expect(keyLines('{"a\\\\":1}').get('a\\')).toBe(1);
    expect(keyLines('{"a').size).toBe(0);
    expect(keyLines('{"a\\').size).toBe(0);
  });
  it('takes a key only inside an object, before a colon', () => {
    expect([...keyLines('"a":1').keys()]).toEqual([]);
    expect([...keyLines('["a":1]').keys()]).toEqual([]);
    expect([...keyLines('{"a","b":1}').keys()]).toEqual(['b']);
    expect([...keyLines('{"k":"v"}').keys()]).toEqual(['k']);
    expect([...keyLines(',').keys()]).toEqual([]);
    expect([...keyLines('1,{"a":1}').keys()]).toEqual(['a']);
  });
  it('counts array places by their commas', () => {
    expect([...keyLines('[{"a":1},{"a":2}]').keys()]).toEqual(['0\0a', '1\0a']);
    expect([...keyLines('{"x":[{"a":1},{"a":2}]}').keys()]).toEqual(['x', 'x\x000\0a', 'x\x001\0a']);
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

describe('suppressionsMessage, code spans', () => {
  it('fences a value with a run of backticks by the run, not by its single ticks', () => {
    const text = suppressionsMessage({
      config: 'knip.json',
      list: [{ file: 'knip.json', lines: [], option: 'ignore', values: ['a``b'], fix: 'fix' }],
    });
    expect(text).toContain('``` a``b ```');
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
