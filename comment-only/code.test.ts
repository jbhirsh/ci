import { createRequire } from 'node:module';
import type ts from 'typescript';
import { describe, expect, it } from 'vitest';
import { codeOf, commentOnly, directives, needsTypeScript, readable } from './code.ts';

const api = createRequire(import.meta.url)('typescript') as typeof ts;
const same = (file: string, before: string, after: string) => commentOnly(api, file, before, after);

describe('a TypeScript file', () => {
  it.each([
    ['a shorter comment', '// one long reason\nconst a = 1;', '// why\nconst a = 1;'],
    ['a comment taken out', 'const a = 1; // one\n', 'const a = 1;\n'],
    ['a doc comment', '/** Adds. */\nexport const f = () => 1;', 'export const f = () => 1;'],
    ['a note in JSX', 'const a = <div>\n  {/* why */}\n  <b />\n</div>;', 'const a = <div>\n  <b />\n</div>;'],
    [
      'a reason on a lint line',
      '// eslint-disable-next-line x -- long\nf();',
      '// eslint-disable-next-line x -- short\nf();',
    ],
  ])('reads %s as the same', (_name, before, after) => {
    expect(same('a.tsx', before, after)).toBe(true);
  });

  it.each([
    ['a changed value', 'const a = 1;', 'const a = 2;'],
    ['let for const', 'const a = 1;', 'let a = 1;'],
    ['a new line that ends a return', 'function f() { return 1; }', 'function f() { return\n1; }'],
    ['a lint line taken out', '// eslint-disable-next-line x\nf();', 'f();'],
    ['a lint line moved', '// @ts-expect-error\nf();\ng();', 'f();\n// @ts-expect-error\ng();'],
    ['text in JSX', 'const a = <p>one two</p>;', 'const a = <p>one  two</p>;'],
    ['a comment marker in a string', "const a = '// x';", "const a = '// y';"],
    ['a file that no longer parses', 'const a = 1;', 'const a = ;'],
    ['a type annotation in a comment being code', 'const a = 1;', '// ok\n'],
  ])('reads %s as a change', (_name, before, after) => {
    expect(same('a.tsx', before, after)).toBe(false);
  });

  it('says nothing without TypeScript', () => {
    expect(commentOnly(null, 'a.ts', '// a\n', '// b\n')).toBe(false);
    expect(commentOnly(null, 'a.ts', 'x', 'x')).toBe(true);
  });
});

describe('a YAML file', () => {
  const run = (script: string) => `jobs:\n  a:\n    steps:\n      - run: |\n          ${script}\n          echo hi\n`;

  it.each([
    ['a comment above a key', '# long\na: 1\n', 'a: 1\n'],
    ['a comment in a script', run('# long'), run('# short')],
  ])('reads %s as the same', (_name, before, after) => {
    expect(same('a.yml', before, after)).toBe(true);
  });

  it.each([
    ['a changed value', 'a: 1\n', 'a: 2\n'],
    ['a changed command', run('ls'), run('rm x')],
    ['a heading in a text block', 'p: |\n  # One\n', 'p: |\n  # Two\n'],
    [
      'a line in a heredoc',
      run('cat <<EOF\n          # a\n          EOF'),
      run('cat <<EOF\n          # b\n          EOF'),
    ],
    ['a comment after a continued line', run('ls \\\n          # a'), run('ls \\')],
    ['a lint directive taken out', '# nosemgrep: x\na: 1\n', 'a: 1\n'],
    ['a comment in a folded script', 'run: >\n  echo a\n  # b\n  echo c\n', 'run: >\n  echo a\n  echo c\n'],
    ['a line in a quoted string', run('echo "a\n          # b\n          "'), run('echo "a\n          "')],
    [
      'a line in an escaped heredoc',
      run('cat <<\\EOF\n          # a\n          EOF'),
      run('cat <<\\EOF\n          EOF'),
    ],
    ['a blank line in a value', 'a: one\n\n  two\n', 'a: one\n  two\n'],
    ['a comment in an anchored block', 'k: &x |\n  # a\n', 'k: &x |\n  # b\n'],
    ['a value quoted over lines', 'a: "one\n  # b"\n', 'a: "one\n  # c"\n'],
  ])('reads %s as a change', (_name, before, after) => {
    expect(same('a.yml', before, after)).toBe(false);
  });
});

describe('a CSS file', () => {
  it('reads a comment by punctuation as nothing', () => {
    expect(same('a.css', 'a {/* x */color: red}', 'a {color: red}')).toBe(true);
  });

  it('reads a comment and spacing as the same', () => {
    expect(same('a.css', '/* long */\na {  color: red; }\n', 'a { color: red; }')).toBe(true);
  });

  it.each([
    ['a changed rule', 'a { color: red }', 'a { color: blue }'],
    ['a comment inside a string', "a::before { content: '/* x */' }", "a::before { content: '/* y */' }"],
    ['a space that parts two selectors', 'a :hover {}', 'a:hover {}'],
    ['spaces in a string', 'a{content:"  x"}', 'a{content:" x"}'],
    ['a comment that joins two names', '.a/**/.b {}', '.a .b {}'],
  ])('reads %s as a change', (_name, before, after) => {
    expect(same('a.css', before, after)).toBe(false);
  });
});

it('reads no other kind of file', () => {
  expect(codeOf(api, 'a.sh', 'ls')).toBe(null);
  expect(same('a.swift', '// a', '// b')).toBe(false);
  expect([readable('a.css'), readable('a.md'), needsTypeScript('a.ts.tmpl')]).toEqual([true, false, true]);
});

it('finds the lines a tool reads', () => {
  expect(directives('/**\n * Why.\n * @public\n */')).toEqual(['@public']);
  expect(directives('/* v8 ignore next */')).toEqual(['v8 ignore next']);
});
