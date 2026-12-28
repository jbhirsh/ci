// Which lines `parseTable` and `withPair` take as the tool's own, and which they keep as typed. A
// note, a frame line or a row matches only as a whole line.
import { beforeEach, describe, expect, it, vi } from 'vitest';

// body.ts is loaded here, outside any test, so every later fresh import gets this copy. Run inside a
// test, its module-level patterns would count as that test's alone to Stryker, not body.ts's tests.
const body = await vi.importActual<typeof import('../pr-template/body.ts')>('../pr-template/body.ts');
vi.doMock('../pr-template/body.ts', () => body);

// Loaded afresh for each test, as its patterns are built at load. A mutation run switches a mutant
// on only in code a test runs.
let revisions: typeof import('./revisions.ts');
beforeEach(async () => {
  vi.resetModules();
  revisions = await import('./revisions.ts');
});

const REPO = 'o/r';
const A = 'a'.repeat(40);
const B = 'b'.repeat(40);
const LINK = `[\`aaaaaaa\`](https://github.com/o/r/commit/${A})`;
const HEAD = `<a href="https://github.com/o/r/commit/${A}"><code>aaaaaaa</code></a>`;
const COMPARE = `[compare](https://github.com/o/r/compare/${B}...${A})`;
const HTML_COMPARE = `<a href="https://github.com/o/r/compare/${B}...${A}">compare</a>`;
const ROW = `<tr><td>${HEAD}</td><td>why</td></tr>`;
const read = (...lines: string[]) => revisions.parseTable(lines.join('\n'), REPO);
const left = (n: string, noun = 'revision') => `_${n} earlier ${noun} left out to stay under GitHub's limit._`;
const unlisted = (head: string) => `_${head} not listed: the list keeps the first head and the latest ones._`;

describe('parseTable, the notes of what it left out', () => {
  it.each([
    [left('1'), 1, 0],
    [left('10', 'revisions'), 10, 0],
    [unlisted('1 earlier head is'), 0, 1],
    [unlisted('21 earlier heads are'), 0, 21],
  ])('counts %s', (line, omitted, capped) => {
    expect(read(line)).toEqual({ rows: [], rest: [], omitted, capped });
  });

  it.each([`x${left('1')}`, `${left('1')}.`, `.${unlisted('1 earlier head is')}`, `${unlisted('1 earlier head is')}0`])(
    'keeps a line that only holds a note: %s',
    (line) => {
      expect(read(line)).toEqual({ rows: [], rest: [line], omitted: 0, capped: 0 });
    },
  );
});

describe('parseTable, the old frame lines', () => {
  it.each([
    '<table>',
    '<tbody>',
    '<colgroup><col width="1"></colgroup>',
    '<table><tbody>',
    '<thead><tr><th>x</th></tr></thead>',
    '<tr><th>Head</th></tr>',
    '|Rev | Head|',
    '| Rev| Head |',
    '| Rev |Head |',
    '|  What changed  | Why |',
  ])('drops %s', (line) => {
    expect(read(line)).toEqual({ rows: [], rest: [], omitted: 0, capped: 0 });
  });

  it.each([
    ['.<table>', '.&lt;table>'],
    ['<tbody>_', '&lt;tbody>_'],
    ['<table', '&lt;table'],
    ['<e>', '<e>'],
    ['<tr><th>Head</th></tr> a', '&lt;tr>&lt;th>Head&lt;/th>&lt;/tr> a'],
    ['a <thead></thead>', 'a &lt;thead>&lt;/thead>'],
    ['<thead></thead> a', '&lt;thead>&lt;/thead> a'],
    ['.| Rev | Head|', '.| Rev | Head|'],
  ])('keeps %s as typed, its table tags defused', (line, kept) => {
    expect(read(line).rest).toEqual([kept]);
  });
});

describe('parseTable, rows', () => {
  const row = (rev: number, current: boolean, what: string, prev: string | null = null) => ({
    rev,
    current,
    sha: A,
    typed: [],
    prev,
    note: '',
    rows: [what],
  });

  it.each([
    [`| 1 | ${LINK} | what | why |`, row(1, false, '| what | why |')],
    [`| 12 (current) | ${LINK} | what | why |`, row(12, true, '| what | why |')],
    [` | ${LINK} | what| why |`, row(1, false, '| — | what \\| why |')],
    [`| 3 | ${LINK} | ${COMPARE} | why |`, row(3, false, '| — | why |', B)],
    [`| 3 | ${LINK} | ${HTML_COMPARE} | why |`, row(3, false, '| — | why |', B)],
    [`| 3 | ${LINK} | x ${COMPARE} | why |`, row(3, false, `| x ${COMPARE} | why |`)],
    [`| 3 | ${LINK} | ${COMPARE} x | why |`, row(3, false, `| ${COMPARE} x | why |`)],
    [`| 3 | ${LINK} | x ${HTML_COMPARE} | why |`, row(3, false, `| x ${HTML_COMPARE} | why |`)],
    [`| 3 | ${LINK} | ${HTML_COMPARE} x | why |`, row(3, false, `| ${HTML_COMPARE} x | why |`)],
  ])('reads %s', (line, want) => {
    expect(read(line).rows).toEqual([want]);
  });

  it('adds a one-cell row of the old HTML table to the revision above it', () => {
    expect(read(ROW, '  <tr>  <td>more line</td>  </tr>').rows).toEqual([row(1, false, '| more line | why |')]);
  });

  it.each([
    ['text before it', '.<tr><td>more</td></tr>'],
    ['text after it', '<tr><td>more</td></tr>.'],
  ])('does not take a one-cell row with %s as a line of the revision', (_, line) => {
    expect(read(ROW, line).rows).toEqual([row(1, false, '| — | why |')]);
  });
});

describe('withPair, above a closing footer', () => {
  const PAIR = '<!-- pr-changes:revisions -->\n<!-- /pr-changes:revisions -->';

  it('goes above a rule and its one italic line', () => {
    expect(revisions.withPair('body\n\n---\n\n_Made by a tool_\n')).toBe(
      `body\n\n${PAIR}\n\n---\n\n_Made by a tool_\n`,
    );
  });

  it.each(['body\n---\n__<tbody>', 'body\n---\ny\n_not the whole footer_'])(
    'goes at the end of %j, which closes with no footer',
    (body) => {
      expect(revisions.withPair(body)).toBe(`${body}\n\n${PAIR}\n`);
    },
  );
});
