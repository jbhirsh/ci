// The tables a description holds: their rows, and whether a cell shows any text.

import { must } from '../lib/must.ts';

/** A revision table's frame the changes tool writes, not author rows; revisions.ts reads it too. */
export const TABLE_HEAD_LINE = /^\|\s*What changed\s*\|\s*Why\s*\|$/i;

export const TABLE_RULE_LINE = /^\|(?:\s*:?-{3,}:?\s*\|)+$/;

export const TABLE_EMPTY_LINE = /^\|(?:\s*\|)+$/;

/** The revisions end marker, alone on a trimmed line. */
const REVISIONS_END_ALONE = /^<!-- \/pr-changes:revisions -->$/;

/** A line ending a revision's block: `</details>` alone, the next `<details>` or the end marker. */
const blockEnds = (row: string) =>
  row.toLowerCase() === '</details>' || /^<details\b/i.test(row) || REVISIONS_END_ALONE.test(row);

/**
 * Rows of the revision summarized at `at`, read like the changes tool: `|` lines to `blockEnds`,
 * sans frame. Comment blocks are skipped. Null if the summary never closes.
 *
 * @param text the description, fenced code aside
 * @param at
 */
export function revisionRows(text: string, at: number): { rows: string[]; framed: boolean } | null {
  const from = text.lastIndexOf('\n', at) + 1;
  const lines = text.slice(from).split('\n');
  const close = summaryClose(lines);
  if (close === null) return null;
  // A one-line block has no rows: the lines after it are another block's.
  const oneLine = close === 0 && /^\s*<details\b/i.test(must(lines[0])) && /<\/details>\s*$/i.test(must(lines[0]));
  return tableRows(oneLine ? [] : lines.slice(close + 1));
}

/** The line that closes the summary, or null when a block ends before it does. */
function summaryClose(lines: string[]): number | null {
  // The summary may wrap: its rows start after the line that closes it.
  let close = 0;
  // Before the summary tag there is only `<details>`, with no `>` to close one.
  while (!/<\/summary>/i.test(must(lines[close]))) {
    close++;
    if (close === lines.length || blockEnds(must(lines[close]).trim())) return null;
  }
  return close;
}

/** A block's `|` rows up to its end, and whether a header and rule frame them. Comment blocks are skipped. */
function tableRows(lines: string[]) {
  const rows: string[] = [];
  let head = false;
  let rule = false;
  let comment = false;
  for (const raw of lines) {
    const row = raw.trim();
    if (blockEnds(row)) break;
    if (comment || row.startsWith('<!--')) {
      // A comment block ends on the line that holds its `-->`, which is the comment's too.
      comment = !row.includes('-->', comment ? 0 : 4);
      continue;
    }
    head ||= TABLE_HEAD_LINE.test(row);
    rule ||= head && TABLE_RULE_LINE.test(row);
    if (isDataRow(row)) rows.push(row);
  }
  return { rows, framed: head && rule };
}

const isDataRow = (row: string) =>
  row.startsWith('|') && !TABLE_HEAD_LINE.test(row) && !TABLE_RULE_LINE.test(row) && !TABLE_EMPTY_LINE.test(row);

/** A letter or a digit, of any script. */
const LETTER = /[\p{L}\p{N}]/u;

/**
 * Whether a cell shows text: a letter or digit outside comments, tags, entities, or in code.
 * Dashes, emoji, autolinks and `<img>` tags are empty. No backtracking patterns.
 */
export function holdsText(cell: string) {
  let out = '';
  let code = '';
  // Cleared once one is left unclosed, so a later opener is not searched for again.
  const open = { tags: true, comments: true };
  for (let i = 0; i < cell.length;) {
    if (cell[i] === '`') {
      const run = backticks(cell, i);
      out += run.text;
      code += run.code;
      i = run.to;
      continue;
    }
    const skipped = markupEnd(cell, i, open);
    if (skipped !== null) i = skipped;
    else out += cell[i++];
  }
  return LETTER.test(code) || LETTER.test(out.replace(/&(?:#\d{1,7}|#x[\da-f]{1,6}|[a-z][a-z\d]{1,31});/gi, ''));
}

/** A run of backticks at `i`: the code it encloses, or the run itself as text when nothing closes it. */
function backticks(cell: string, i: number) {
  let n = 0;
  while (cell[i + n] === '`') n++;
  const end = findRun(cell, i + n, n);
  if (end === -1) return { text: cell.slice(i, i + n), code: '', to: i + n };
  return { text: '', code: cell.slice(i + n, end), to: end + n };
}

/** Past the comment or tag that opens at `i`, or null when none does or it never closes. */
function markupEnd(cell: string, i: number, open: { tags: boolean; comments: boolean }): number | null {
  if (open.comments && cell.startsWith('<!--', i)) {
    const end = cell.indexOf('-->', i + 4);
    if (end !== -1) return end + 3;
    open.comments = false;
  }
  if (open.tags && cell[i] === '<' && /[A-Za-z/!?]/.test(cell[i + 1] ?? '')) {
    const end = cell.indexOf('>', i + 1);
    if (end !== -1) return end + 1;
    open.tags = false;
  }
  return null;
}

/**
 * A row's What changed and Why cells, split at each `|` not written `\|`, as GitHub reads them.
 *
 * @param row a trimmed line starting `|`
 */
const rowCells = (row: string): [string, string] => {
  const parts = row.split(/(?<!\\)\|/);
  return [parts[1] ?? '', parts[2] ?? ''];
};

/**
 * What is wrong with the current revision's rows, for `head`: none filled, or one half-filled
 * (ci#140). An empty row beside a filled one is fine.
 *
 * @param rows the revision's rows, its table's frame aside
 * @param head the PR's head sha
 */
export function revisionRowProblems(rows: string[], head: string): string[] {
  const sha = head.slice(0, 7);
  const filled = rows.map((row) => rowCells(row).map(holdsText));
  if (!filled.some(([what, why]) => what && why)) {
    return [
      `fill Revisions' current revision, \`${sha}\`: its table has no row with both cells filled. In the description, write one row for each change this push made, both cells in plain words, such as \`| The cap fails closed | It's the only paid API |\` (each row opens with \`|\`; write a pipe in a cell as \`\\|\`). Do it once this push's \`PR changes\` run has ended: a run still going can write an older copy over your edit`,
    ];
  }
  const half = filled.filter(([what, why]) => what !== why).length;
  if (half > 0) {
    return [
      `fill both cells of every row in Revisions' current revision, \`${sha}\`: ${half === 1 ? '1 row has' : `${half} rows have`} an empty What changed or Why`,
    ];
  }
  return [];
}

/**
 * Where a run of exactly `n` backticks starts, from `from`, or -1.
 */
export function findRun(text: string, from: number, n: number) {
  for (let at = text.indexOf('`', from); at !== -1; at = text.indexOf('`', at)) {
    let len = 0;
    while (text[at + len] === '`') len++;
    if (len === n) return at;
    at += len;
  }
  return -1;
}
