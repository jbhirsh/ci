import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { ESLint } from 'eslint';
import { beforeAll, describe, expect, it } from 'vitest';
import shared from './shared.config.js';

/** A rule, code it flags and code like it that it passes. */
type Sample = [rule: string, bad: string, good: string];

const fn = (body: string, params = 'a: number, b: number') => `export function f(${params}) {\n${body}\n}\n`;
const nested = (depth: number) =>
  Array.from({ length: depth }, (_, i) => `if (a > ${i}) {`).join('\n') + '\nb++;\n' + '}'.repeat(depth);
const statements = (count: number) => Array.from({ length: count }, (_, i) => `export const v${i} = ${i};`).join('\n');

/** A test that asserts with chai, which sonarjs's assertion rules read. */
const chai = (assertion: string) =>
  `import { assert } from 'chai';\nit('x', () => {\n  const got = Math.random();\n  ${assertion}\n});\n`;

const SONAR: Sample[] = [
  [
    'array-callback-without-return',
    'export const r = [1].map((x) => {\n  x++;\n});\n',
    'export const r = [1].map((x) => x + 1);\n',
  ],
  [
    'for-loop-increment-sign',
    fn('for (let i = 0; i < a; i--) b++;\nreturn b;'),
    fn('for (let i = 0; i < a; i++) b++;\nreturn b;'),
  ],
  ['index-of-compare-to-positive-number', fn('return [a].indexOf(b) > 0;'), fn('return [a].indexOf(b) >= 0;')],
  ['inverted-assertion-arguments', chai('assert.equal(1, got);'), chai('assert.equal(got, 1);')],
  [
    'no-all-duplicated-branches',
    fn('if (a > b) return 1;\nelse return 1;'),
    fn('if (a > b) return 1;\nelse return 2;'),
  ],
  [
    'no-associative-arrays',
    fn("const list: number[] = [];\nlist['key'] = a;\nreturn list;"),
    fn("const list: Record<string, number> = {};\nlist['key'] = a;\nreturn list;"),
  ],
  ['no-collection-size-mischeck', fn('return [a, b].length >= 0;'), fn('return [a, b].length > 0;')],
  [
    'no-dead-store',
    fn('let c = a;\nc = b;\nreturn c;\n'.replace('return c;\n', 'const d = c;\nc = d + 1;\nreturn d;')),
    fn('let c = a;\nc += b;\nreturn c;'),
  ],
  [
    'no-duplicated-branches',
    fn(
      'if (a > 1) {\n  b += 1;\n  b *= 2;\n} else if (a > 0) {\n  b += 1;\n  b *= 2;\n} else {\n  b = 0;\n}\nreturn b;',
    ),
    fn(
      'if (a > 1) {\n  b += 1;\n  b *= 2;\n} else if (a > 0) {\n  b += 2;\n  b *= 3;\n} else {\n  b = 0;\n}\nreturn b;',
    ),
  ],
  [
    'no-element-overwrite',
    fn('const list: number[] = [];\nlist[0] = a;\nlist[0] = b;\nreturn list;'),
    fn('const list: number[] = [];\nlist[0] = a;\nlist[1] = b;\nreturn list;'),
  ],
  [
    'no-empty-collection',
    fn('const list: number[] = [];\nreturn list.map((x) => x + a + b);'),
    fn('const list = [a, b];\nreturn list.map((x) => x);'),
  ],
  [
    'no-equals-in-for-termination',
    fn('for (let i = 0; i != a; i += 2) b++;\nreturn b;'),
    fn('for (let i = 0; i < a; i += 2) b++;\nreturn b;'),
  ],
  [
    'no-extra-arguments',
    fn('const one = (x: number) => x;\n// @ts-expect-error an extra argument\nreturn one(a, b);'),
    fn('const one = (x: number, y: number) => x + y;\nreturn one(a, b);'),
  ],
  [
    'no-gratuitous-expressions',
    fn('if (a) {\n  if (a) return b;\n}\nreturn 0;'),
    fn('if (a) {\n  if (b) return b;\n}\nreturn 0;'),
  ],
  [
    'no-identical-conditions',
    fn('if (a > 1) return 1;\nelse if (a > 1) return b;\nreturn 0;'),
    fn('if (a > 1) return 1;\nelse if (a > 2) return b;\nreturn 0;'),
  ],
  ['no-identical-expressions', fn('return a > 1 && a > 1;'), fn('return a > 1 && b > 1;')],
  [
    'no-identical-functions',
    'export const one = (a: number) => {\n  const b = a + 1;\n  const c = b * 2;\n  return c - 1;\n};\nexport const two = (a: number) => {\n  const b = a + 1;\n  const c = b * 2;\n  return c - 1;\n};\n',
    'export const one = (a: number) => {\n  const b = a + 1;\n  const c = b * 2;\n  return c - 1;\n};\nexport const two = (a: number) => one(a) + 1;\n',
  ],
  ['no-ignored-return', fn('[a, b].map((x) => x);\nreturn a;'), fn('return [a, b].map((x) => x);')],
  ['no-in-misuse', fn("return 'x' in ['x', a, b];"), fn("return 'x' in { x: a, y: b };")],
  [
    'no-incorrect-string-concat',
    fn("return 'a' + 1 + a + b;").replace(
      "return 'a' + 1 + a + b;",
      "const s: string = 'x';\nreturn s + null + a + b;",
    ),
    fn("const s: string = 'x';\nreturn s + String(a + b);"),
  ],
  [
    'no-redundant-assignments',
    'export function f(a: string) {\n  let x = "";\n  x = "";\n  return x + a;\n}\n',
    'export function f(a: string) {\n  let x = "";\n  x += a;\n  return x;\n}\n',
  ],
  [
    'no-redundant-jump',
    'export function f(list: number[]) {\n  for (const x of list) {\n    list.push(x);\n    continue;\n  }\n}\n',
    'export function f(list: number[]) {\n  for (const x of list) {\n    if (x) continue;\n    list.push(x);\n  }\n}\n',
  ],
  ['no-same-argument-assert', chai('assert.equal(got, got);'), chai('assert.equal(got, 2);')],
  [
    'no-unthrown-error',
    fn("if (a > b) new Error('no');\nreturn 0;"),
    fn("if (a > b) throw new Error('no');\nreturn 0;"),
  ],
  [
    'no-unused-collection',
    fn('const list: number[] = [];\nlist.push(a);\nreturn b;'),
    fn('const list: number[] = [];\nlist.push(a, b);\nreturn list;'),
  ],
  [
    'no-use-of-empty-return-value',
    fn('const log = () => {\n  b++;\n};\nconst c = log();\nreturn c;'),
    fn('const next = () => b + 1;\nconst c = next();\nreturn c + a;'),
  ],
  ['non-existent-operator', fn('let c = a;\nc =+ b;\nreturn c;'), fn('let c = a;\nc += b;\nreturn c;')],
  [
    'null-dereference',
    'export function f() {\n  const x = null;\n  return x.foo;\n}\n',
    'export function f() {\n  const x = { foo: 1 };\n  return x.foo;\n}\n',
  ],
  ['values-not-convertible-to-numbers', fn('return { x: a } > b;', 'a: number, b: number'), fn('return a > b;')],
  ['cognitive-complexity', fn(`${nested(6)}\nreturn b;`), fn(`${nested(5)}\nreturn b;`)],
  [
    'super-linear-regex',
    'export const f = (s: string) => /\\s*x$/.test(s);\n',
    'export const f = (s: string) => /^\\s*x$/.test(s);\n',
  ],
];

const SAMPLES: Sample[] = [
  ...SONAR.map(([rule, bad, good]): Sample => [`sonarjs/${rule}`, bad, good]),
  [
    'max-params',
    'export const f = (a: 1, b: 2, c: 3, d: 4, e: 5, g: 6) => [a, b, c, d, e, g];\n',
    'export const f = (a: 1, b: 2, c: 3, d: 4, e: 5) => [a, b, c, d, e];\n',
  ],
  ['max-lines', statements(601), `${statements(600)}\n\n// a comment\n`],
  [
    '@typescript-eslint/no-deprecated',
    'export class C {\n  /** @deprecated use fresh */\n  old() {}\n}\nnew C().old();\n',
    'export class C {\n  fresh() {}\n}\nnew C().fresh();\n',
  ],
  [
    '@typescript-eslint/switch-exhaustiveness-check',
    "export function f(a: 'x' | 'y') {\n  switch (a) {\n    case 'x':\n      return 1;\n  }\n  return 0;\n}\n",
    "export function f(a: 'x' | 'y') {\n  switch (a) {\n    case 'x':\n      return 1;\n    case 'y':\n      return 2;\n  }\n}\n",
  ],
  [
    '@typescript-eslint/no-unnecessary-condition',
    'export const f = (a: object) => (a ? 1 : 0);\n',
    'export const f = (a?: object) => (a ? 1 : 0);\n',
  ],
  [
    '@typescript-eslint/no-non-null-assertion',
    'export const f = (a?: string) => a!;\n',
    "export const f = (a?: string) => a ?? '';\n",
  ],
  [
    '@typescript-eslint/no-floating-promises',
    'export const f = () => {\n  Promise.resolve(1);\n};\n',
    'export const f = async () => {\n  await Promise.resolve(1);\n};\n',
  ],
  [
    '@eslint-community/eslint-comments/no-use',
    '// eslint-disable-next-line no-var\nexport var a = 1;\n',
    '// a plain comment\nexport const a = 1;\n',
  ],
  [
    'jsdoc/check-param-names',
    '/** @param b - not it */\nexport const f = (a: number) => a;\n',
    '/** @param a - it */\nexport const f = (a: number) => a;\n',
  ],
];

/** The rules each file was flagged by, by its path. */
const flagged = new Map<string, string[]>();

const nameOf = (rule: string, kind: 'bad' | 'good') => `${rule.replaceAll(/[@/]/g, '_')}.${kind}`;

/** Sonar's assertion rules look only at test files. */
const fileOf = ([rule, code]: Sample, kind: 'bad' | 'good') =>
  `src/${nameOf(rule, kind)}${code.includes("from 'chai'") ? '.test' : ''}.ts`;

beforeAll(async () => {
  const cwd = mkdtempSync(path.join(tmpdir(), 'shared-lint-'));
  const files: Record<string, string> = {
    'src/long.test.ts': statements(1000),
    'src/longer.test.ts': statements(1001),
    'src/banged.test.ts': 'export const f = (a?: string) => a!;\n',
    'src/sure.test.ts': 'export const f = (a: object) => (a ? 1 : 0);\n',
  };
  for (const sample of SAMPLES) {
    files[fileOf(sample, 'bad')] = sample[1];
    files[fileOf([sample[0], sample[2], ''], 'good')] = sample[2];
  }
  mkdirSync(path.join(cwd, 'src'));
  writeFileSync(
    path.join(cwd, 'tsconfig.json'),
    JSON.stringify({ compilerOptions: { strict: true, target: 'es2023', module: 'nodenext' }, include: ['src'] }),
  );
  for (const [file, text] of Object.entries(files)) writeFileSync(path.join(cwd, file), text);
  const eslint = new ESLint({
    cwd,
    overrideConfigFile: true,
    baseConfig: [...shared, { languageOptions: { parserOptions: { projectService: true, tsconfigRootDir: cwd } } }],
  });
  for (const result of await eslint.lintFiles(Object.keys(files))) {
    flagged.set(
      path.relative(cwd, result.filePath),
      result.messages.map((message) => message.ruleId ?? message.message),
    );
  }
}, 120_000);

describe('the shared lint file', () => {
  it.each(SAMPLES)('%s flags the bad sample and passes the good one', (rule, bad, good) => {
    const passed = flagged.get(fileOf([rule, good, ''], 'good'));
    expect(flagged.get(fileOf([rule, bad, good], 'bad'))).toContain(rule);
    expect(passed).toBeDefined();
    expect(passed).not.toContain(rule);
  });

  it('lets a test file run to 1,000 lines', () => {
    expect(flagged.get('src/long.test.ts')).not.toContain('max-lines');
    expect(flagged.get('src/longer.test.ts')).toContain('max-lines');
  });

  it('lets a test file use ! and check what cannot be false', () => {
    expect(flagged.get('src/banged.test.ts')).not.toContain('@typescript-eslint/no-non-null-assertion');
    expect(flagged.get('src/sure.test.ts')).not.toContain('@typescript-eslint/no-unnecessary-condition');
  });
});
