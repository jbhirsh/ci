import { describe, expect, it } from 'vitest';
import {
  REVISIONS_BUDGET,
  budgeted,
  capChain,
  goalSentence,
  headHistory,
  parseTable,
  previousHead,
  renderTable,
  summaryReader,
  withPair,
} from './revisions.ts';
import type { Row } from './revisions.ts';

const REPO = 'o/r';
const A = 'a'.repeat(40);
const B = 'b'.repeat(40);
const C = 'c'.repeat(40);
const ZW = String.fromCharCode(0x200b);
const LS = String.fromCharCode(0x2028);
const head = (sha: string) => `[\`${sha.slice(0, 7)}\`](https://github.com/${REPO}/commit/${sha})`;
const ahref = (sha: string) =>
  `<a href="https://github.com/${REPO}/commit/${sha}"><code>${sha.slice(0, 7)}</code></a>`;
const revision = (r: Partial<Row> & { sha: string; rev: number }): Row => ({
  current: false,
  prev: null,
  note: '',
  rows: [],
  typed: [],
  ...r,
});
const open = (sha: string, ...body: string[]) =>
  [`<details>`, `<summary>${ahref(sha)}</summary>`, '', ...body].join('\n');

describe('headHistory, what is a head and what is not', () => {
  const forced = (id: string) => ({ event: 'head_ref_force_pushed', commit_id: id });

  it('reads a sha only whole: nothing before it, nothing after it', () => {
    expect(headHistory([forced(`zz${A}`), forced(B)], { head: B, before: null })).toEqual({
      chain: [],
      fromTimeline: false,
    });
    expect(headHistory([forced(`${A}zz`), forced(B)], { head: B, before: null })).toEqual({
      chain: [],
      fromTimeline: false,
    });
    expect(headHistory([forced(A), forced(B)], { head: `zz${B}`, before: null })).toEqual({
      chain: [],
      fromTimeline: false,
    });
    expect(headHistory([forced(A)], { head: `${B}zz`, before: null }).chain).toEqual([]);
  });

  it('skips events that are not objects', () => {
    const events = [null, undefined, forced(A), 7, forced(B)] as unknown as Record<
      string,
      unknown
    >[];
    expect(headHistory(events, { head: B, before: null })).toEqual({
      chain: [A, B],
      fromTimeline: true,
    });
  });

  it('puts the head before this push in the chain only when it is a head', () => {
    expect(headHistory([forced(A), forced(B)], { head: C, before: 'not-a-head' }).chain).toEqual([
      A,
      B,
      C,
    ]);
    expect(headHistory([forced(A), forced(B)], { head: C, before: `${B}zz` }).chain).toEqual([
      A,
      B,
      C,
    ]);
  });

  it('does not list the head twice when the head before it is the head', () => {
    expect(headHistory([forced(A)], { head: B, before: B })).toEqual({
      chain: [A, B],
      fromTimeline: true,
    });
    expect(headHistory([forced(A), forced(B)], { head: B, before: B })).toEqual({
      chain: [A, B],
      fromTimeline: true,
    });
  });

  it('says it is not from the timeline when the chain is only the head', () => {
    expect(headHistory([forced(A)], { head: A, before: null })).toEqual({
      chain: [],
      fromTimeline: false,
    });
    expect(headHistory([forced(A)], { head: A, before: A })).toEqual({
      chain: [],
      fromTimeline: false,
    });
  });
});

describe('capChain at the cap', () => {
  it('keeps all of a chain exactly as long as the cap', () => {
    const chain = ['1', '2', '3', '4', '5'];
    expect(capChain(chain, 5)).toEqual({
      kept: chain.map((sha, i) => ({ sha, rev: i + 1 })),
      omitted: 0,
    });
    expect(capChain(chain, 4).omitted).toBe(1);
  });
});

describe('withPair around the index block and the end', () => {
  const START = '<!-- pr-changes:revisions -->';
  const END = '<!-- /pr-changes:revisions -->';
  const INDEX = '<!-- pr-changes:index -->\n<!-- abc=def -->\n<!-- /pr-changes:index -->';

  it('puts the pair first when the index block starts the description', () => {
    expect(withPair(`${INDEX}\n`)).toBe(`${START}\n${END}\n\n${INDEX}\n`);
  });

  it('gives the pair lines of its own when the index block shares a line', () => {
    expect(withPair(`text ${INDEX}\n`)).toBe(`text \n${START}\n${END}\n\n${INDEX}\n`);
  });

  it('adds no extra line break when the index block starts a line', () => {
    expect(withPair(`text\n${INDEX}\n`)).toBe(`text\n${START}\n${END}\n\n${INDEX}\n`);
  });

  it('trims the end of the text it appends to, not the start', () => {
    expect(withPair('  text  \n\n\n')).toBe(`  text\n\n${START}\n${END}\n`);
    expect(withPair('   \n')).toBe(`${START}\n${END}\n`);
  });
});

describe('parseTable: typed lines that would read as a current row', () => {
  const rowsOf = (body: string) => parseTable(open(A, body, '', '</details>'), REPO).rows[0];

  it('defuses a head link with `(current)` at the start of a typed row', () => {
    for (const lead of [
      `| ${head(B)} (current) | y |`,
      `|${head(B)} (current) | y |`,
      `|   ${head(B)} (current) | y |`,
      `| **${head(B)}** (current) | y |`,
      `| **👉 ${head(B)}** (current) | y |`,
      `| ${head(B)}(current) | y |`,
      `| ${head(B)}   (current) | y |`,
    ]) {
      expect(rowsOf(lead).rows[0]).toContain(`(current${ZW})`);
    }
    expect(rowsOf(`${head(B)} (current) typed`).typed).toEqual([`${head(B)} (current${ZW}) typed`]);
    expect(rowsOf(`**${head(B)}** (current) typed`).typed[0]).toContain(`(current${ZW})`);
  });

  it('leaves a `(current)` elsewhere in a typed row alone', () => {
    expect(rowsOf(`| a ${head(B)} (current) | y |`).rows).toEqual([
      `| a ${head(B)} (current) | y |`,
    ]);
    expect(rowsOf(`| ${head(B)} x (current) | y |`).rows[0]).not.toContain(ZW);
    expect(rowsOf(`| \`abcdef0\` (current) | y |`).rows[0]).not.toContain(ZW);
    const full = `[\`abcdef0123\`](https://github.com/${REPO}/commit/${B}) (current)`;
    expect(rowsOf(full).typed).toEqual([full]);
  });

  it('defuses the old four-column current row: `(current)` in a cell before a head link', () => {
    const old = (first: string) => `| ${first} | ${head(B)} | w | y |`;
    const found = rowsOf(old('2 (current)')).rows[0];
    expect(found).toBe(`| 2 (current${ZW}) | ${head(B)} \\| w \\| y |`);
    expect(rowsOf(old('fix (current) thing')).rows[0]).toContain(`(current${ZW})`);
    expect(rowsOf(`|  2 (current)  |   ${head(B)} | w | y |`).rows[0]).toContain(`(current${ZW})`);
    expect(rowsOf(`| 2 (current) |${head(B)} | w | y |`).rows[0]).toContain(`(current${ZW})`);
    // Not when the link is not in the next cell, or the cell is not the first.
    expect(rowsOf(`| 2 (current) | x ${head(B)} | w | y |`).rows[0]).not.toContain(ZW);
    expect(rowsOf(`| x | y (current) | ${head(B)} | z |`).rows[0]).not.toContain(ZW);
    expect(rowsOf(`| 2 (current) | [\`xyzxyzx\`](u) | w | y |`).rows[0]).not.toContain(ZW);
    expect(rowsOf(`| 2 (current) | [\`abcdef\`](u) | w | y |`).rows[0]).not.toContain(ZW);
    expect(rowsOf(`| [x] (current) | ${head(B)} | w | y |`).rows[0]).not.toContain(ZW);
  });
});

describe('parseTable: rows written to two cells', () => {
  const rowsOf = (...body: string[]) =>
    parseTable(open(A, ...body, '', '</details>'), REPO).rows[0].rows;

  it('writes a row of other counts as it will read', () => {
    expect(rowsOf('| a | b | c |')).toEqual(['| a | b \\| c |']);
    expect(rowsOf('| a |')).toEqual(['| a | |']);
    expect(rowsOf('| a | b |')).toEqual(['| a | b |']);
    expect(rowsOf('| a | b | c | d |')).toEqual(['| a | b \\| c \\| d |']);
    expect(rowsOf('|| x | y |')).toEqual(['|  | x \\| y |']);
    expect(rowsOf('| a | b | |')).toEqual(['| a | b \\| |']);
    expect(rowsOf('| a\\|b | c |')).toEqual(['| a\\|b | c |']);
    expect(rowsOf('|')).toEqual(['|']);
  });
});

describe('parseTable: old shapes', () => {
  const four = (what: string, why: string, rev = '1') =>
    `| ${rev} | ${head(A)} | ${what} | ${why} |`;
  const read = (...lines: string[]) =>
    parseTable(
      ['| Rev | Head | What changed | Why |', '| --- | --- | --- | --- |', ...lines].join('\n'),
      REPO,
    );

  it('keeps a compare link that ends at another head out of the revision', () => {
    const compare = `<a href="https://github.com/${REPO}/compare/${B}...${C}">compare <code>bbbbbbb…ccccccc</code></a>`;
    const t = read(four(`${compare}<br>fix`, 'y'));
    expect(t.rows[0].prev).toBeNull();
    const ok = `<a href="https://github.com/${REPO}/compare/${B}...${A}">compare <code>bbbbbbb…aaaaaaa</code></a>`;
    expect(read(four(`${ok}<br>fix`, 'y')).rows[0].prev).toBe(B);
  });

  it('keeps a line that merely mentions rewriting as the What it is', () => {
    const t = read(four('was rewritten<br>Opened', 'y'));
    expect(t.rows[0].rows).toEqual(['| was rewritten | y |']);
    expect(t.rows[0].note).toBe('Opened');
    const real = read(four('rewritten from <code>bbbbbbb</code><br>fix', 'y'));
    expect(real.rows[0].note).toBe('rewritten from <code>bbbbbbb</code>');
    expect(real.rows[0].rows).toEqual(['| fix | y |']);
  });

  it('keeps the What of an old row as it was typed, bold or not, and the Why with its pipes', () => {
    expect(read(four('**w**', 'y')).rows[0].rows).toEqual(['| **w** | y |']);
    expect(read(four('w', 'y | z')).rows[0].rows).toEqual(['| w | y \\| z |']);
    expect(read(four('w', 'y | z | q | r')).rows[0].rows).toEqual(['| w | y \\| z \\| q \\| r |']);
    expect(read(four('w', 'y')).rows[0].rows).toEqual(['| w | y |']);
  });

  it('reads an old row that is empty as having no rows', () => {
    expect(read(four('', '')).rows[0].rows).toEqual([]);
  });

  it('takes a two-column row only with a leading pipe and two cells', () => {
    const t = parseTable(`${head(A)} | y`, REPO);
    expect(t.rows).toEqual([]);
    expect(t.rest).toHaveLength(1);
    const one = parseTable(`| **👉 ${head(A)}** (current) |`, REPO);
    expect(one.rows).toEqual([]);
    expect(one.rest).toHaveLength(1);
    const oneOld = parseTable(`| ${head(A)} |`, REPO);
    expect(oneOld.rows).toEqual([]);
  });

  it('unbolds a bold row only, and leaves a plain row as typed', () => {
    const plain = parseTable(`| ${head(A)}<br>**w** | y |`, REPO);
    expect(plain.rows[0].rows).toEqual(['| **w** | y |']);
    const bold = parseTable(`| **👉 ${head(A)}** (current)<br>**w** | y |`, REPO);
    expect(bold.rows[0].rows).toEqual(['| w | y |']);
  });

  it('numbers the revisions of a table by their place, and the newest wins a tie', () => {
    const rows = [
      revision({ rev: 3, sha: A }),
      revision({ rev: 3, sha: B }),
      revision({ rev: 2, sha: C }),
    ];
    expect(previousHead(rows)).toBe(A);
    expect(previousHead([...rows].reverse())).toBe(B);
    expect(previousHead([revision({ rev: 1, sha: A }), revision({ rev: 2, sha: B })])).toBe(B);
  });
});

describe('parseTable: the details blocks', () => {
  it('reads a block that runs to the end of the description without a closing line', () => {
    const t = parseTable(`<details>\n<summary>${ahref(A)}</summary>\n\n| a | b |`, REPO);
    expect(t.rows).toHaveLength(1);
    expect(t.rows[0].rows).toEqual(['| a | b |']);
    const bare = parseTable(`<details>\n<summary>${ahref(A)}</summary>`, REPO);
    expect(bare.rows).toHaveLength(1);
  });

  it('ends a block at an indented closing line', () => {
    const t = parseTable(`${open(A, '| a | b |', '  </details>')}\n| stray | line |`, REPO);
    expect(t.rows[0].rows).toEqual(['| a | b |']);
    expect(t.rows[0].typed).toEqual([]);
    expect(t.rest).toEqual(['| stray | line |']);
  });

  it('ends a block that is one line, whatever follows on later lines', () => {
    for (const tail of ['', '  ', ' \t']) {
      const t = parseTable(
        `<details><summary>${ahref(A)}</summary></details>${tail}\n| stray | line |\ntyped`,
        REPO,
      );
      expect(t.rows).toHaveLength(1);
      expect(t.rows[0].rows).toEqual([]);
      expect(t.rest).toEqual(['| stray | line |', 'typed']);
    }
  });

  it('ends a block at the next block, indented or not', () => {
    const t = parseTable(
      `<details>\n<summary>${ahref(A)}</summary>\n| a | b |\n   <details>\n<summary>${ahref(B)}</summary>\n| c | d |`,
      REPO,
    );
    expect(t.rows.map((r) => r.sha)).toEqual([A, B]);
    expect(t.rows[0].rows).toEqual(['| a | b |']);
    expect(t.rows[1].rows).toEqual(['| c | d |']);
  });

  it('does not end a block at a line that only mentions a details tag', () => {
    const t = parseTable(
      `<details>\n<summary>${ahref(A)}</summary>\n| a | b |\nsee <details> docs`,
      REPO,
    );
    expect(t.rows).toHaveLength(1);
    expect(t.rows[0].typed).toEqual(['see &lt;details> docs']);
    expect(t.rest).toEqual([]);
  });

  it('reads an indented summary line', () => {
    const t = parseTable(
      `<details>\n   <summary>${ahref(A)}</summary>\n| a | b |\n</details>`,
      REPO,
    );
    expect(t.rows).toHaveLength(1);
    expect(t.rows[0].rows).toEqual(['| a | b |']);
  });

  it('keeps the opener of a block that is not a revision, defanged, and reads the lines after it', () => {
    const t = parseTable('<details>\nnot a summary\n| a | b |\n</details>', REPO);
    expect(t.rows).toEqual([]);
    expect(t.rest).toEqual(['&lt;details>', 'not a summary', '| a | b |', '&lt;/details>']);
  });

  it('does not take a tag in the middle of a line, or a line with a separator, for a block', () => {
    const mid = parseTable(`x <details><summary>${ahref(A)}</summary></details>`, REPO);
    expect(mid.rows).toEqual([]);
    const split = parseTable(`<details><summary>${ahref(A)}</summary>${LS}more`, REPO);
    expect(split.rows).toEqual([]);
    expect(split.rest).toHaveLength(1);
  });
});

describe('parseTable: the old HTML table', () => {
  const row = (sha: string, why: string, mid = '') =>
    `<tr><td>${ahref(sha)}</td>${mid}<td>${why}</td></tr>`;

  it('reads a row followed by a row that is not a line of it', () => {
    const t = parseTable(`${row(A, 'why')}\n<tr class="x"><td>a</td></tr>`, REPO);
    expect(t.rows).toHaveLength(1);
    expect(t.rest).toHaveLength(1);
  });

  it('reads a row with trailing spaces, and one broken over lines with trailing spaces', () => {
    expect(parseTable(`${row(A, 'why')}   `, REPO).rows).toHaveLength(1);
    expect(parseTable(`<tr><td>${ahref(A)}</td>\n<td>why</td></tr>  `, REPO).rows).toHaveLength(1);
    expect(parseTable(`<tr><td>${ahref(A)}</td>  \n<td>why</td></tr>`, REPO).rows).toHaveLength(1);
  });

  it('keeps blank lines in a why as a break, with leading and trailing blanks dropped', () => {
    const t = (why: string) => parseTable(row(A, why), REPO).rows[0].rows;
    expect(t('a\r\rb')).toEqual(['| — | a<br><br>b |']);
    expect(t('a\n\nb')).toEqual(['| — | a<br><br>b |']);
    expect(t(`a${LS} ${LS}b`)).toEqual(['| — | a<br><br>b |']);
    expect(t('\n\nwhy\n\n')).toEqual(['| — | why |']);
    expect(t('a\r\nb')).toEqual(['| — | a b |']);
  });

  it('adds a line of what changed from a row across the table, and ignores an empty one', () => {
    const t = parseTable(
      `${row(A, 'why')}\n<tr><td colspan="2">first</td></tr>\n<tr><td colspan="2"></td></tr>\n<tr><td colspan="2">second</td></tr>`,
      REPO,
    );
    expect(t.rows[0].rows).toEqual(['| first<br>second | why |']);
    const empty = parseTable(`${row(A, '')}\n<tr><td colspan="2"> </td></tr>`, REPO);
    expect(empty.rows[0].rows).toEqual([]);
  });

  it('does not read a row across the table when no revision is open', () => {
    const t = parseTable('<tr><td colspan="2">first</td></tr>', REPO);
    expect(t.rows).toEqual([]);
    expect(t.rest).toHaveLength(1);
  });

  it('stops a broken row at a line that starts a row or a table end, indented or not', () => {
    const t = parseTable(
      `<tr><td>${ahref(A)}</td>\n  </tbody>\n<td>why</td></tr>\n${row(B, 'next')}`,
      REPO,
    );
    expect(t.rows.map((r) => r.sha)).toEqual([B]);
  });
});

describe('renderTable and budgeted', () => {
  it('drops a row of nothing, and shows the placeholder when none is left', () => {
    const t = (rows: string[]) =>
      renderTable({ rows: [revision({ rev: 1, sha: A, rows })], rest: [], omitted: 0 }, REPO, {
        heading: false,
      });
    expect(t(['  ', '| a | b |', LS])).toBe(t(['| a | b |']));
    expect(t(['  ', LS])).toBe(t([]));
    expect(t([])).toContain('\n|  |  |\n');
    expect(t(['| a | b |'])).not.toContain('|  |  |');
  });

  it('budgets exactly at the limit, and drops the oldest of the middle when over', () => {
    const rowsAt = (pad: number) =>
      [5, 4, 3, 2, 1].map((n) =>
        revision({
          rev: n,
          sha: String(n).repeat(40),
          current: n === 5,
          rows: [`| ${'x'.repeat(n === 3 ? pad : 20)} | y |`],
        }),
      );
    const base = renderTable({ rows: rowsAt(0), rest: [], omitted: 0 }, REPO, { heading: true });
    const pad = REVISIONS_BUDGET - base.length;
    const exact = { rows: rowsAt(pad), rest: [], omitted: 0 };
    expect(renderTable(exact, REPO, { heading: true })).toHaveLength(REVISIONS_BUDGET);
    expect(budgeted(exact, REPO, { heading: true })).toBe(
      renderTable(exact, REPO, { heading: true }),
    );
    const over = { rows: rowsAt(pad + 1), rest: [], omitted: 0 };
    const out = budgeted(over, REPO, { heading: true });
    expect(out.length).toBeLessThanOrEqual(REVISIONS_BUDGET);
    expect(out).toContain('1 earlier revision left out');
    // The oldest of the middle ones (revision 2) goes, the later ones stay.
    expect(out).toContain('2'.repeat(7) === '' ? '' : ahref('3'.repeat(40)));
    expect(out).toContain(ahref('4'.repeat(40)));
    expect(out).not.toContain(ahref('2'.repeat(40)));
    expect(out).toContain(ahref('1'.repeat(40)));
    expect(out).toContain(ahref('5'.repeat(40)));
  });
});

describe('goalSentence', () => {
  it('finds the heading with spaces around it, and the first line of text under it', () => {
    expect(goalSentence(['  ## Goal  ', '', '   ', 'Make it work. Then more.'])).toBe(
      'Make it work.',
    );
    expect(goalSentence(['## Problem', '### Sub', '#tag is text. More.'])).toMatch(
      /^#.?tag is text\.$/,
    );
    expect(goalSentence(['## Goal', '  ', '  Indented words here.  '])).toBe(
      'Indented words here.',
    );
    expect(goalSentence(['## Goal', 'No stop at all   '])).toBe('No stop at all');
    expect(goalSentence(['## Goal', '# Title', '###### Deep', 'Words.'])).toBe('Words.');
  });

  it('does not take other headings for the goal', () => {
    expect(goalSentence(['x ## Goal', 'Words.'])).toBe('');
    expect(goalSentence(['## Goals', 'Words.'])).toBe('');
    expect(goalSentence(['##Goal', 'Words.'])).toBe('');
    expect(goalSentence(['## Goal x', 'Words.'])).toBe('');
    expect(goalSentence(['Intro.', '## Goal', 'Words.'])).toBe('Words.');
    expect(goalSentence(['## Goal'])).toBe('');
    expect(goalSentence(['## Goal', '## Changes'])).toBe('');
  });
});

describe('summaryReader', () => {
  const read = summaryReader('o/r');
  it('has no note key when there is no note, and none when the note follows a link only', () => {
    expect(read(`<summary>${ahref(A)}</summary>`)).toStrictEqual({ sha: A, current: false });
    expect(read(`<summary>${ahref(A)} · </summary>`)).toStrictEqual({
      sha: A,
      current: false,
      note: '',
    });
    expect(read(`<summary>${ahref(A)}   </summary>`)).toStrictEqual({ sha: A, current: false });
  });
});

describe('parseTable: where an old HTML row ends', () => {
  const row = (sha: string, why: string) => `<tr><td>${ahref(sha)}</td><td>${why}</td></tr>`;

  it('reads a complete row, and leaves the line after it alone', () => {
    const t = parseTable(`${row(A, 'why')}\ntyped line`, REPO);
    expect(t.rows).toHaveLength(1);
    expect(t.rest).toEqual(['typed line']);
  });

  it('ends a broken row at a row or table tag that starts a line, not at one inside a line', () => {
    const broken = (inside: string) => `<tr><td>${ahref(A)}</td>\n<td>why\n${inside}</td></tr>`;
    for (const inside of ['<tr>x', '  <tr>x', '<tbody>x', '</tbody>x', '<table>x', '</table>x']) {
      // `<table>` opens a table inside the row's cell: it is no end.
      const expected = inside.includes('<table>') && !inside.includes('/') ? 1 : 0;
      expect(parseTable(broken(inside), REPO).rows, inside).toHaveLength(expected);
    }
    expect(parseTable(broken('see <tr> here'), REPO).rows).toHaveLength(1);
    expect(parseTable(broken('see </tbody> here'), REPO).rows).toHaveLength(1);
  });
});

describe('parseTable: a table row needs its leading pipe', () => {
  const old = (lead: string, tail: string) => `${lead}1 | ${head(A)} | what | why${tail}`;

  it('reads an old four-column row with a leading pipe, with or without a closing one', () => {
    expect(parseTable(old('| ', ' |'), REPO).rows).toHaveLength(1);
    expect(parseTable(old('| ', ''), REPO).rows).toHaveLength(1);
  });

  it('keeps a line with no leading pipe, however many cells it has', () => {
    const t = parseTable(old('', ' |'), REPO);
    expect(t.rows).toEqual([]);
    expect(t.rest).toHaveLength(1);
  });
});

describe('goalSentence headings', () => {
  it('takes a heading with more than one space, and text with a # inside it', () => {
    expect(goalSentence(['##  Goal', 'Fix it.'])).toBe('Fix it.');
    expect(goalSentence(['## Goal', 'Fix C# 5 now. Then more.']).replace(ZW, '')).toBe(
      'Fix C# 5 now.',
    );
  });

  it('skips an indented heading under the goal', () => {
    expect(goalSentence(['## Goal', '  ## Next', 'Real text.'])).toBe('Real text.');
  });
});
