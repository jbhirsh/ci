import { describe, expect, it } from 'vitest';
import { added, exceptionsIn, isTestFile } from './exceptions.ts';

// Built line by line: a comment at a line's start in this file would excuse a test of its own.
const mark = '// slow-test:';
const source = (...lines: string[]) => lines.join('\n');
const one = (...lines: string[]) => exceptionsIn(source(...lines));

describe('isTestFile', () => {
  it.each([
    'a.test.ts',
    'a/b.test.tsx',
    'x.test.mjs',
    '__tests__/a.ts',
    'src/__tests__/unit/a.tsx',
    '__tests__/a.cjs',
    '__tests__/a.mts',
  ])('%s', (f) => {
    expect(isTestFile(f)).toBe(true);
  });

  it.each(['a.ts', 'a.spec.ts', 'e2e/a.test.py', 'my__tests__/a.ts', 'a.test.ts.snap'])('not %s', (f) => {
    expect(isTestFile(f)).toBe(false);
  });
});

describe('exceptionsIn', () => {
  it('reads the reason and the title under it', () => {
    expect(one(`  ${mark} starts git`, "  it('reads the commits', async () => {")).toEqual([
      { name: 'reads the commits', reason: 'starts git' },
    ]);
  });

  it('joins a reason over several comment lines, with CRLF line ends', () => {
    expect(exceptionsIn([`${mark}  starts`, '//   git,', '//twice', 'test("a \\"b\\"", f)'].join('\r\n'))).toEqual([
      { name: 'a \\"b\\"', reason: 'starts git, twice' },
    ]);
  });

  it.each([
    ["it.only('t', f)"],
    ["test.concurrent('t', f)"],
    ["it.each([1, ')'])('t', f)"],
    ['it.each([', "  ['(', 1], // )", "])('t', f)"],
    ['it.for([`)`])("t", f)'],
    ['it.each`', '  a | b', "  ${1} | ${')'}", "`('t', f)"],
    ["it.skipIf(!has('x'))('t', f)"],
    ['test.runIf(on) (', "  't', f)"],
  ])('finds the title of %s', (...call) => {
    expect(one(`${mark} why`, ...call)).toEqual([{ name: 't', reason: 'why' }]);
  });

  it.each([
    ["it.each<[string, Map<string, () => void>]>([])('t', f)"],
    ['test.prop([fc.string()])("t", f)'],
    ["it<Context>('t', f)"],
    ['', "it('t', f)"],
  ])('finds the title of %j', (...call) => {
    expect(one(`${mark} why`, ...call)).toEqual([{ name: 't', reason: 'why' }]);
  });

  // listed by its line, so the owner still sees it
  it.each([
    ["describe('t', f)"],
    ['const x = 1;'],
    ['it(name, f)'],
    ['it.each'],
    ['it.each([1)', "'t'"],
    ['it.each<', "'t'"],
    ['it'],
  ])('lists the line under it when %s has no title', (...under) => {
    expect(one(`${mark} why`, ...under)).toEqual([{ name: under[0], reason: 'why' }]);
  });

  it.each([
    ['a title with angle brackets', "it('renders <b>', f)", 'renders <b>'],
    ['a space after the type arguments', "it.each<number> ([1])('t', f)", 't'],
    ['no bracket right after the call', "  it['only']('t', f)", "it['only']('t', f)"],
    ['a table read from a list', "it.each[cases]([1])('t', f)", "it.each[cases]([1])('t', f)"],
    ['a title that is no string, indented', '    it(name, f)', 'it(name, f)'],
  ])('names a test with %s', (_, line, name) => {
    expect(one(`${mark} why`, line)).toEqual([{ name, reason: 'why' }]);
  });

  it('leaves no space at the end of a reason that ends on an empty comment line', () => {
    expect(one(`${mark} why`, '//', "it('t', f)")).toEqual([{ name: 't', reason: 'why' }]);
  });

  it('excuses nothing at the end of a file', () => {
    expect(one(`${mark} why`)).toEqual([]);
  });

  it('needs a reason, and the mark at the start of the comment', () => {
    expect(one(mark, "it('t', f)")).toEqual([]);
    expect(one(`// not ${mark} why`, "it('t', f)")).toEqual([]);
    expect(one(`const a = '${mark} why';`, "it('t', f)")).toEqual([]);
  });

  it('reads each one of several', () => {
    expect(one(`${mark} a`, "it('one', f)", `${mark} b`, "it('two', f)").map((e) => e.name)).toEqual(['one', 'two']);
  });
});

describe('added', () => {
  const a = { name: 'a', reason: 'r' };

  it('is what the head has that the base has not', () => {
    const reworded = { name: 'a', reason: 'other' };
    expect(added([a], [a])).toEqual([]);
    expect(added([a], [reworded])).toEqual([reworded]);
    expect(added([], [a])).toEqual([a]);
    expect(added([a], [])).toEqual([]);
  });

  it('asks again for a second test with the same words', () => {
    expect(added([a], [a, a])).toEqual([a]);
    expect(added([a, a], [a, a])).toEqual([]);
  });
});
