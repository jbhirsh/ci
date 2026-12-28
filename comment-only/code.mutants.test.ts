// @vitest-environment node
// What each rule keeps and drops, pinned case by case.
import { createRequire } from 'node:module';
import type ts from 'typescript';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const api = createRequire(import.meta.url)('typescript') as typeof ts;

// Loaded afresh per test, or Stryker would miss changes to its constants.
let codeOf: typeof import('./code.ts').codeOf;
let commentOnly: typeof import('./code.ts').commentOnly;
let directives: typeof import('./code.ts').directives;
let needsTypeScript: typeof import('./code.ts').needsTypeScript;
let readable: typeof import('./code.ts').readable;
beforeEach(async () => {
  vi.resetModules();
  ({ codeOf, commentOnly, directives, needsTypeScript, readable } = await import('./code.ts'));
});
const same = (file: string, before: string, after: string) => commentOnly(api, file, before, after);

describe('a line a tool reads', () => {
  it.each([
    'eslint-disable x',
    '@jest-environment jsdom',
    '@ts-ignore',
    'prettier-ignore',
    'Stryker disable all',
    'v8 ignore next',
    'c8 ignore next',
    'istanbul ignore next',
    'knip-ignore',
    'jscpd:ignore-start',
    'nosemgrep: a',
    'codeql[js/x]',
    '@vitest-environment node',
    '@jsx h',
    '@vite-ignore',
    'vite-ignore',
    '#__PURE__',
    '@__PURE__',
    'webpackIgnore: true',
    'sourceMappingURL=a.map',
    '<reference types="x" />',
    '@license MIT',
    '@preserve',
    '@public',
    '@internal',
    'type-coverage:ignore-next-line',
    'depcruise: no',
    'dependency-cruiser: no',
    'noinspection X',
    'stylelint-disable',
    'actionlint: off',
    'zizmor: ignore[x]',
    'yaml-language-server: $schema=x',
  ])('keeps %s behind any comment mark', (line) => {
    for (const comment of [
      `// ${line}`,
      `/// ${line}`,
      `/* ${line} */`,
      `/** ${line} **/`,
      `# ${line}`,
      ` * ${line}`,
      line,
    ]) {
      // Bare, a leading # is read as the comment's mark.
      if (!(comment === line && line.startsWith('#'))) expect(directives(comment)).toEqual([line]);
    }
    expect(directives(`//${line}`)).toEqual([line]);
    if (!line.startsWith('#')) expect(directives(`   ${line}   `)).toEqual([line]);
  });

  it.each(['why eslint is off', '@publicly', '@internals', 'the v8 ignore list', '*/ eslint', ''])(
    'drops %s',
    (line) => {
      expect(directives(`// ${line}`)).toEqual([]);
    },
  );

  it('takes a reason off an ESLint line alone', () => {
    expect(directives('// eslint-disable-next-line x -- why')).toEqual(['eslint-disable-next-line x']);
    expect(directives('// eslint-disable-next-line x   -- why it is')).toEqual(['eslint-disable-next-line x']);
    expect(directives('// eslint-disable-next-line x--why')).toEqual(['eslint-disable-next-line x--why']);
    expect(directives('// nosemgrep: x -- why')).toEqual(['nosemgrep: x -- why']);
  });

  it('takes a mark off the start of the line alone', () => {
    expect(directives('eslint-disable a // b')).toEqual(['eslint-disable a // b']);
  });

  it('takes the closing mark off', () => {
    expect(directives('/* @public*/')).toEqual(['@public']);
    expect(directives('/* @license a */ b')).toEqual(['@license a */ b']);
  });
});

describe('which files are read', () => {
  it.each(['a.ts', 'a.js', 'a.mjs', 'a.cjs', 'a.mts', 'a.cts', 'a.tsx', 'a.jsx', 'a.ts.tmpl'])(
    '%s as a script',
    (f) => {
      expect([needsTypeScript(f), readable(f)]).toEqual([true, true]);
    },
  );

  it.each(['a.yml', 'a.yaml', 'a.css'])('%s without TypeScript', (f) => {
    expect([needsTypeScript(f), readable(f)]).toEqual([false, true]);
    expect(codeOf(null, f, 'a: 1')).not.toBe(null);
  });

  it.each(['a.json', 'a.ts.bak', 'ats', 'a.yml.bak', 'ayml', 'a.css.map', 'acss', 'a.tsz'])('%s not at all', (f) => {
    expect([needsTypeScript(f), readable(f)]).toEqual([false, false]);
    expect(codeOf(api, f, 'a')).toBe(null);
  });
});

describe('a script, in detail', () => {
  it.each(['a.tsx', 'a.jsx', 'a.tsx.tmpl'])('reads JSX in %s', (file) => {
    expect(codeOf(api, file, 'const a = <b />;')).not.toBe(null);
  });

  it('reads no JSX in a .ts file', () => {
    expect(codeOf(api, 'a.ts', 'const a = <b />;')).toBe(null);
    expect(codeOf(api, 'a.ts', 'const a = <number>b;')).not.toBe(null);
  });

  it.each([
    [
      'a doc comment with tags',
      '/** @param a {string} one */\nfunction f(a) {}',
      '/** @param a {number} two */\nfunction f(a) {}',
      'a.js',
    ],
    ['a comment before the end', 'a();\n// one\n', 'a();\n', 'a.ts'],
    ['a comment inside brackets', 'f(/* one */);', 'f();', 'a.ts'],
    ['a comment in an empty block', 'if (a) {\n  // one\n}', 'if (a) {\n}', 'a.ts'],
    ['a comment after a value', 'const a = 1 /* one */;', 'const a = 1;', 'a.ts'],
    ['a comment in empty JSX braces', 'const a = <b c="1">{\n// one\n}</b>;', 'const a = <b c="1">{}</b>;', 'a.tsx'],
    ['blank space between tags', 'const a = <p>\n  <b />\n</p>;', 'const a = <p><b /></p>;', 'a.tsx'],
    ['a comment that quotes a hashbang', '// one #!a\nf();', '// two #!b\nf();', 'a.ts'],
    ['a hashbang kept', '#!/usr/bin/env node\n// one\nf();', '#!/usr/bin/env node\nf();', 'a.ts'],
  ])('reads %s as the same', (_name, before, after, file) => {
    expect(same(file, before, after)).toBe(true);
  });

  it.each([
    ['a changed hashbang', '#!/usr/bin/env node\nf();', '#!/usr/bin/env bun\nf();', 'a.ts'],
    ['a hashbang taken out', '#!/usr/bin/env node\nf();', 'f();', 'a.ts'],
    ['a value in JSX braces', 'const a = <b>{c}</b>;', 'const a = <b>{d}</b>;', 'a.tsx'],
    ['braces taken from JSX', 'const a = <b>{c}</b>;', 'const a = <b>c</b>;', 'a.tsx'],
    ['text beside a tag', 'const a = <p>x<b /></p>;', 'const a = <p><b /></p>;', 'a.tsx'],
    ['a // in JSX text', 'const a = <p>// one</p>;', 'const a = <p>// two</p>;', 'a.tsx'],
    ['a /* in JSX text', 'const a = <p><b />/* one */</p>;', 'const a = <p><b />/* two */</p>;', 'a.tsx'],
    [
      'two directives swapped',
      '// @ts-ignore\n// eslint-disable-next-line x\nf();',
      '// eslint-disable-next-line x\n// @ts-ignore\nf();',
      'a.ts',
    ],
    ['a directive at the end taken out', 'f();\n/* v8 ignore stop */\n', 'f();\n', 'a.ts'],
    ['a directive moved to the end', '// prettier-ignore\nf();', 'f();\n// prettier-ignore\n', 'a.ts'],
    ['a directive after a value taken out', 'const a = 1; // @public\n', 'const a = 1;\n', 'a.ts'],
    ['a directive inside brackets taken out', 'f(/* @vite-ignore */ a);', 'f(a);', 'a.ts'],
    [
      'a directive in JSX braces taken out',
      'const a = <p>{/* prettier-ignore */}<b /></p>;',
      'const a = <p>{}<b /></p>;',
      'a.tsx',
    ],
    ['a string that now parses', 'const a = (;', 'const a = (;\n// x', 'a.ts'],
    ['two statements joined in one block', 'if (a) { b(); }\nc();', 'if (a) { b(); c(); }', 'a.ts'],
  ])('reads %s as a change', (_name, before, after, file) => {
    expect(same(file, before, after)).toBe(false);
  });
});

describe('YAML, line by line', () => {
  const code = (...lines: string[]) => codeOf(null, 'a.yml', lines.join('\n'));
  const is = (...lines: string[]) => lines.join('\n');

  it('drops comments, trailing space and the end of the file', () => {
    expect(code('# one', 'a: 1   ', '  # two', 'b: 2', '', '')).toBe(is('a: 1', 'b: 2'));
  });

  it('keeps a shebang line and a directive', () => {
    expect(code('#!x', '  # actionlint: off', 'a: 1')).toBe(is('#!x', '# actionlint: off', 'a: 1'));
  });

  it('keeps a # that is not at the start of its line', () => {
    expect(code('a: 1 # one', 'b: x#y')).toBe(is('a: 1 # one', 'b: x#y'));
  });

  it.each(['run: |', '- run: |', '  run: |-', 'run: |2+', 'run:  | # why'])(
    'drops a comment in the script of %s',
    (open) => {
      expect(code(open, '      # one', '', '      echo', 'b: 1')).toBe(is(open, '', '      echo', 'b: 1'));
    },
  );

  it.each(['key: |', 'key: >-', '- |', '- >', 'key: &x |', 'key: !t |+', 'key: |2-', '|'])(
    'keeps every line of %s',
    (open) => {
      expect(code(open, '  # one', '', '  two  ', '  3', '# out')).toBe(is(open, '  # one', '', '  two  ', '  3'));
    },
  );

  it.each(['a: b|', 'a: x >', 'a: "|"', '# |'])('opens no block at %s', (line) => {
    expect(code(line, '  # one', 'z: 1')).toBe(line.startsWith('#') ? 'z: 1' : is(line, 'z: 1'));
  });

  it('ends a block at a line no deeper than its key', () => {
    expect(code('- a: |', '    x', '  # out', '  b: 1')).toBe(is('- a: |', '    x', '  b: 1'));
    expect(code('  a: |', '   x', '  # out')).toBe(is('  a: |', '   x'));
  });

  it('keeps a directive in a script, as it stands', () => {
    expect(code('run: |', '  # nosemgrep: x', '  ls')).toBe(is('run: |', '  # nosemgrep: x', '  ls'));
  });

  it('keeps a comment after a continued line, and drops one after that', () => {
    expect(code('run: |', '  ls \\', '  # a', '  # b', '  ls')).toBe(is('run: |', '  ls \\', '  # a', '  ls'));
  });

  it.each(['cat <<EOF', 'cat <<-EOF', "cat << 'EOF'", 'cat <<"E"', 'cat <<\\_E', 'echo "a', "echo 'a", 'echo "a" "b'])(
    'keeps the comments of a script with %s',
    (line) => {
      expect(code('run: |', '  # one', `  ${line}`)).toBe(is('run: |', '  # one', `  ${line}`));
    },
  );

  it.each(['echo "a" \'b\'', 'echo \\"', "echo \\'", 'echo $((1<<2))', "# don't <<EOF"])(
    'drops the comments of a script with %s',
    (line) => {
      const kept = line.startsWith('#') ? ['run: |'] : ['run: |', `  ${line}`];
      expect(code('run: |', '  # one', `  ${line}`)).toBe(is(...kept));
    },
  );

  it('takes the key after list dashes as the block’s column', () => {
    expect(code('-   a: |', '      x', '    # out')).toBe(is('-   a: |', '      x'));
    expect(code('- - a: |', '      x', '    # out')).toBe(is('- - a: |', '      x'));
  });

  it('takes list dashes only from the start of a line', () => {
    expect(code('a- b: |', ' x', ' # one')).toBe(is('a- b: |', ' x', ' # one'));
  });

  it('reads a line of only spaces as part of the block', () => {
    expect(code(' key: |', '   x', ' ', '   # one')).toBe(is(' key: |', '   x', ' ', '   # one'));
    // The quote after it still makes a # line data.
    expect(code(' run: |', '   # one', ' ', '   echo "a')).toBe(is(' run: |', '   # one', ' ', '   echo "a'));
  });

  it('looks for data no further than the script’s own block', () => {
    expect(code('- run: |', '    # one', '    ls', '', "  name: don't")).toBe(
      is('- run: |', '    ls', '', "  name: don't"),
    );
    expect(code('run: |', '  # one', '', '  echo "a')).toBe(is('run: |', '  # one', '', '  echo "a'));
  });

  it.each(['a: "one', "a: 'one", '- "one', '"one', "a: 'it''s", 'a: "x\\"', '  - - "one', 'a:   "'])(
    'cannot read %s',
    (line) => {
      expect(code(line, '  two')).toBe(null);
    },
  );

  it.each(['a: "one"', "a: 'it''s'", 'a: "x\\"y"', "a: don't", 'a: b "c', '- "one"', "a: ''"])('reads %s', (line) => {
    expect(code(line)).toBe(line);
  });
});

describe('CSS, to the letter', () => {
  const code = (text: string) => JSON.parse(codeOf(null, 'a.css', text) as string) as [string, string[]];

  it.each([
    ['  a   {\n  b: c;\n}  ', 'a { b: c; }'],
    ['a{/* x */b:c}', 'a{b:c}'],
    ['a{b:c;/* x */}', 'a{b:c;}'],
    ['a,/* x */b{}', 'a,b{}'],
    ['a/* x */,b{}', 'a,b{}'],
    ['a/* x */{}', 'a{}'],
    ['/* x */a{}/* y */', 'a{}'],
    ['a{}/* x\n * y\n */b{}', 'a{}b{}'],
    ['.a/* x */.b{}', '.a\u0001.b{}'],
    ['.a /* x */.b{}', '.a .b{}'],
    ['.a/* x */ .b{}', '.a .b{}'],
    ['.a/* x *//* y */.b{}', '.a\u0001.b{}'],
    ['a{b:"/* x */  y"}', 'a{b:"/* x */  y"}'],
    ["a{b:'\\'  /* x */'}", "a{b:'\\'  /* x */'}"],
    ['a{b:"\\\n  c"}', 'a{b:"\\\n  c"}'],
    ['a{b:"c\n  d"}', 'a{b:"c d"}'],
  ])('reads %j', (text, out) => {
    expect(code(text)).toEqual([out, []]);
  });

  it('keeps each directive', () => {
    expect(code('/* stylelint-disable */\na{}  /* why */ /* prettier-ignore */')).toEqual([
      'a{}',
      ['stylelint-disable', 'prettier-ignore'],
    ]);
  });
});

describe('the edges of each pattern', () => {
  const yaml = (...lines: string[]) => codeOf(null, 'a.yml', lines.join('\n'));
  const is = (...lines: string[]) => lines.join('\n');

  // A comment under an opening is kept; under any other line it goes.
  it.each([
    '|',
    '  >',
    'a: |',
    'a:  |',
    '-  |',
    '-\t>',
    'a: !x |',
    'a: &ab  !c |',
    'a: |+',
    'a: |-',
    'a: |9',
    'a: >2-',
    'a: |-2',
    'a: | ',
    'a: |  # why it is',
    'a: |#x',
  ])('opens a block at %j', (line) => {
    expect(yaml(line, '     # one', '     x')).toBe(is(line.trimEnd(), '     # one', '     x'));
  });

  it.each([
    'a: |x',
    'a: x|',
    'a:|',
    'a-|',
    'a: x |',
    'a: !x|',
    'a: x !y |',
    'a: |22',
    'a: | x',
    'a: |++2',
    'a: ||',
    '- x |',
    'a: |+x',
  ])('opens none at %j', (line) => {
    expect(yaml(line, '     # one', 'z: 1')).toBe(is(line, 'z: 1'));
  });

  it.each([
    '"',
    "'",
    '  "ab',
    '-  "ab',
    '- - "ab',
    'ab:  "cd',
    'ab: "c\\"d',
    "ab: 'c''",
    '- ab: "cd',
    'a.b-c: "d',
    'ab: "cd\\\\',
  ])('finds the quote left open in %j', (line) => {
    expect(yaml(line, 'x')).toBe(null);
  });

  it.each(['ab cd: e "f', 'x "ab', 'a:"b', 'a: b: "c', '#a: "b', '"ab" # c', 'ab: "cd" # "', "a: 'b' x", 'a: "b\\\\"'])(
    'finds none in %j',
    (line) => {
      expect(yaml(line)).not.toBe(null);
    },
  );

  it('takes a comment’s indent and marks off a directive', () => {
    expect(yaml('   #   nosemgrep: a   ', 'b: 1')).toBe(is('# nosemgrep: a', 'b: 1'));
  });

  it('reads a run block only at the start of its line', () => {
    expect(yaml('a: run: |', '  # one', '  x')).toBe(is('a: run: |', '  # one', '  x'));
    expect(yaml('-  run: |', '     # one', '     x')).toBe(is('-  run: |', '     x'));
  });

  it('reads no other line as a comment in a script’s data check', () => {
    // A quote after a `#` that doesn't start its line still counts.
    expect(yaml('run: |', '  # one', '  ls # "')).toBe(is('run: |', '  # one', '  ls # "'));
    expect(yaml('run: |', '  # one', '  echo "ab" "cd"', "  echo 'ab' 'cd'")).toBe(
      is('run: |', '  echo "ab" "cd"', "  echo 'ab' 'cd'"),
    );
  });

  it('keeps a line of spaces inside a block, and goes on past it', () => {
    expect(yaml('run: |', '  x', '', '  # one', ' ', '  y')).toBe(is('run: |', '  x', '', ' ', '  y'));
    expect(yaml('run: |', '  # one', ' ', '  echo "a')).toBe(is('run: |', '  # one', ' ', '  echo "a'));
  });

  it('reads JSX only for a name that ends in x', () => {
    expect(codeOf(api, 'x.tmpl.ts', 'const a = <number>b;')).not.toBe(null);
    expect(codeOf(api, 'a.jsx', 'const a = <b />;')).not.toBe(null);
  });

  it('reads an ESLint reason to its end, and a closing mark only at the end', () => {
    expect(directives('// eslint-disable x -- one\ttwo')).toEqual(['eslint-disable x']);
    expect(directives('/* @license **/ ')).toEqual(['@license']);
    expect(directives('* @public')).toEqual(['@public']);
    expect(directives('** @public')).toEqual(['@public']);
  });

  it.each([['a{b:"x\\\n/* y */"}'], ["a{b:'x\\\n/* y */'}"], ['a{b:"x\\"/* y */"}']])(
    'leaves the string in %j alone',
    (text) => {
      expect(JSON.parse(codeOf(null, 'a.css', text) as string)).toEqual([text, []]);
    },
  );
});

describe('a script’s tokens', () => {
  it('are the tree, its comments left out', () => {
    expect(codeOf(api, 'a.tsx', '#!x\n// @public\nconst a = <p b="1">c {d}{/* e */}</p>; // f\n')).toMatchSnapshot();
    expect(
      codeOf(api, 'a.ts', '/** g */\nfunction f() {\n  // eslint-disable-next-line h\n}\n// @preserve\n'),
    ).toMatchSnapshot();
  });

  it('put directives in the order they are written', () => {
    const [, tokens] = JSON.parse(
      codeOf(api, 'a.ts', 'f(); // @public\ng(/* @preserve */); /* @license */') as string,
    ) as [string, string[]];
    expect(tokens.filter((t) => t.startsWith('# '))).toEqual(['# @public', '# @preserve', '# @license']);
    expect(tokens.indexOf('# @public')).toBeLessThan(tokens.indexOf('# @preserve'));
    expect(tokens.indexOf('# @license')).toBeGreaterThan(tokens.indexOf('# @preserve'));
  });
});
