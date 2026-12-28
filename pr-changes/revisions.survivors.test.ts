import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Row, Table } from './revisions.ts';

// Loaded afresh for each test, or Stryker would miss changes to its constants.
let REVISIONS_BUDGET: (typeof import('./revisions.ts'))['REVISIONS_BUDGET'];
let budgeted: (typeof import('./revisions.ts'))['budgeted'];
let goalSentence: (typeof import('./revisions.ts'))['goalSentence'];
let headHistory: (typeof import('./revisions.ts'))['headHistory'];
let parseTable: (typeof import('./revisions.ts'))['parseTable'];
let renderTable: (typeof import('./revisions.ts'))['renderTable'];
let withPair: (typeof import('./revisions.ts'))['withPair'];
beforeEach(async () => {
  vi.resetModules();
  ({ REVISIONS_BUDGET, budgeted, goalSentence, headHistory, parseTable, renderTable, withPair } =
    await import('./revisions.ts'));
});

const REPO = 'o/r';
const A = 'a'.repeat(40);
const B = 'b'.repeat(40);
const C = 'c'.repeat(40);
const ahref = (sha: string) => `<a href="https://github.com/${REPO}/commit/${sha}"><code>${sha.slice(0, 7)}</code></a>`;
const mdhead = (sha: string) => `[\`${sha.slice(0, 7)}\`](https://github.com/${REPO}/commit/${sha})`;
const forced = (id: string) => ({ event: 'head_ref_force_pushed', commit_id: id });

describe('headHistory, the head before the push', () => {
  it('adds `before` once, only when it is a sha and not the chain end already', () => {
    expect(headHistory([forced(A), forced(B)], { head: C, before: null }).chain).toEqual([A, B, C]);
    expect(headHistory([forced(A), forced(B)], { head: C, before: 'zz' }).chain).toEqual([A, B, C]);
    expect(headHistory([forced(A), forced(B)], { head: C, before: B }).chain).toEqual([A, B, C]);
    expect(headHistory([forced(A)], { head: C, before: B }).chain).toEqual([A, B, C]);
  });
});

describe('the notes of a past run, read whole lines only', () => {
  const omitted = "_3 earlier revisions left out to stay under GitHub's limit._";
  const capped = '_2 earlier heads are not listed: the table keeps the first head and the latest ones._';
  it('counts a note that is the whole line', () => {
    expect(parseTable(omitted, REPO).omitted).toBe(3);
    expect(parseTable(capped, REPO).capped).toBe(2);
  });
  it('keeps a line with the note inside it as text', () => {
    for (const line of [`see ${omitted}`, `${omitted} see`, `see ${capped}`, `${capped} see`]) {
      const t = parseTable(line, REPO);
      expect(t.omitted).toBe(0);
      expect(t.capped).toBe(0);
      expect(t.rest).toHaveLength(1);
    }
  });
});

describe('withPair and the footer', () => {
  const footer = '---\n\n_made by a tool_';
  const pairAt = (out: string) => out.indexOf('<!--', 0);
  it('puts the pair ahead of a footer at the end of the description', () => {
    for (const tail of ['', '\n', '\n\n']) {
      const out = withPair(`body\n\n${footer}${tail}`);
      expect(pairAt(out)).toBeGreaterThan(out.indexOf('body'));
      expect(pairAt(out)).toBeLessThan(out.indexOf('---'));
    }
  });
  it('reads a rule with trailing spaces, blank lines and trailing spaces after the italic line', () => {
    expect(pairAt(withPair('body\n\n---  \n\n_note_'))).toBeLessThan(
      withPair('body\n\n---  \n\n_note_').indexOf('---'),
    );
    const two = withPair('body\n---\n\n\n_note_');
    expect(pairAt(two)).toBeLessThan(two.indexOf('---'));
    const spaced = withPair('body\n---\n\n_note_   ');
    expect(pairAt(spaced)).toBeLessThan(spaced.indexOf('---'));
    const crlf = withPair('body\r\n---\r\n\r\n_note_\r\n');
    expect(pairAt(crlf)).toBeLessThan(crlf.indexOf('---'));
  });
  it('does not take a footer in the middle of the description for the end', () => {
    const out = withPair('top\n\n---\n\n_note_\n\nmore text');
    expect(pairAt(out)).toBeGreaterThan(out.indexOf('more text'));
  });
});

describe('the frame of an old table', () => {
  const rest = (text: string) => parseTable(text, REPO).rest;
  it('drops every shape of the frame lines', () => {
    for (const line of [
      '<table><tbody>',
      '<table> <tbody>',
      '<tr><th>What changed</th><th>Why</th></tr>',
      '<tr> <th>What changed</th><th>Why</th></tr>',
      '|Rev|',
      '| Rev|',
      '|Rev |',
      '|What changed|',
    ]) {
      expect(rest(line), line).toEqual([]);
    }
  });
  it('keeps a line that only holds or ends in a frame line', () => {
    for (const line of ['x <table>', '<table>x', '<tr><th>x</th></tr> y', 'x | Rev |']) {
      expect(rest(line), line).toHaveLength(1);
    }
  });
});

describe('the rows of an old HTML table', () => {
  const row = (sha: string, why: string) => `<tr><td>${ahref(sha)}</td><td>${why}</td></tr>`;
  const whatOf = (text: string) => parseTable(text, REPO).rows[0].rows.join('\n');
  it('reads a following row with a space between its cells', () => {
    expect(whatOf(`${row(A, 'why')}\n<tr> <td>more</td> </tr>`)).toContain('more');
  });
  it('does not read a row that opens with something else as a following row', () => {
    expect(whatOf(`${row(A, 'why')}\n<trx><tr><td>more</td></tr>`)).not.toContain('more');
  });
});

describe('summaries with a details closer inside', () => {
  const summary = (note: string) => `<summary>${ahref(A)} · ${note}</summary>`;
  it('is no revision when `</details>` sits in the summary, and ends no block there', () => {
    const t = parseTable(`<details>${summary('x')}\n|`, REPO);
    expect(t.rows).toHaveLength(1);
    const odd = parseTable(`<details><summary>${ahref(A)}</details></summary>`, REPO);
    expect(odd.rows).toHaveLength(0);
    expect(odd.rest).toHaveLength(1);
  });
  it('holds the block to the closing line when the opener only has `</details>` in a note', () => {
    const t = parseTable([`<details>${summary('a </details> b')}`, '| x | y |', '</details>'].join('\n'), REPO);
    expect(t.rows).toHaveLength(1);
    expect(t.rows[0].rows).toEqual(['| x | y |']);
    expect(t.rows[0].note).toContain('/details');
  });
  it('has no previous head for a row without a compare link', () => {
    expect(parseTable(`<details>${summary('x')}\n</details>`, REPO).rows[0].prev).toBeNull();
  });
});

describe('cells of a row', () => {
  it('keeps a Why with a pipe and text after the last pipe', () => {
    const t = parseTable(`| ${mdhead(A)} | why1|why2`, REPO);
    expect(t.rows[0].rows.join('')).toContain('why1');
    expect(t.rows[0].rows.join('')).toContain('why2');
  });
  it('keeps a row of blanks as it is', () => {
    const rows: Row[] = [{ rev: 1, current: false, sha: A, prev: null, note: '', rows: ['|   |'], typed: [] }];
    const out = renderTable({ rows, rest: [], omitted: 0, capped: 0 }, REPO, { heading: false });
    expect(out).toContain('\n|   |\n');
  });
});

describe('compare lines inside an old row', () => {
  const compare = `https://github.com/${REPO}/compare/${A}...${B}`;
  const rowOf = (what: string) => parseTable(`| **${mdhead(B)}**<br>${what} | why |`, REPO).rows[0];
  it('takes a whole compare line as the previous head', () => {
    expect(rowOf(`[x](${compare})`).prev).toBe(A);
    expect(rowOf(`<a href="${compare}" title="t">x</a>`).prev).toBe(A);
  });
  it('keeps a line that only has a compare link in it', () => {
    expect(rowOf(`see [x](${compare})`).prev).toBeNull();
    expect(rowOf(`[x](${compare}) after`).prev).toBeNull();
  });
});

describe('goalSentence', () => {
  it('cuts at the first stop followed by a space', () => {
    expect(goalSentence(['## Goal', 'One. Two.'])).toBe('One.');
  });
  it('does not match across a line separator', () => {
    const text = `ab${String.fromCharCode(0x2028)}cd. ef`;
    expect(goalSentence(['## Goal', text])).not.toBe('cd.');
  });
});

describe('budgeted at the limit', () => {
  const row = (rev: number, sha: string, extra = ''): Row => ({
    rev,
    current: false,
    sha,
    prev: null,
    note: '',
    rows: [`| x | w${extra} |`],
    typed: [],
  });
  const shaOf = (n: number) => String(n).repeat(40);
  const table = (rows: Row[]): Table => ({ rows, rest: [], omitted: 0, capped: 0 });
  it('keeps a table exactly REVISIONS_BUDGET long whole', () => {
    const rows = [row(1, shaOf(1)), row(2, shaOf(2)), row(3, shaOf(3))];
    const base = renderTable(table(rows), REPO, { heading: true }).length;
    rows[1] = row(2, shaOf(2), 'y'.repeat(REVISIONS_BUDGET - base));
    const out = budgeted(table(rows), REPO, { heading: true });
    expect(out).toHaveLength(REVISIONS_BUDGET);
    expect(out).toContain(shaOf(2).slice(0, 7));
  });
  it('drops the later of two middle revisions with the same number first', () => {
    const big = 'y'.repeat(REVISIONS_BUDGET / 2 - 100);
    const rows = [row(1, shaOf(1)), row(2, shaOf(2), big), row(2, shaOf(3), big), row(4, shaOf(4))];
    const out = budgeted(table(rows), REPO, { heading: true });
    expect(out).toContain(shaOf(2).slice(0, 7));
    expect(out).not.toContain(shaOf(3).slice(0, 7));
  });
});
