// Whether a PR's description is in the shared shape (ci#79), in every app. The master is
// `.github/pull_request_template.md`; structure.ts checks a template against it, and this reads a
// description written from it. Shape only, never words. It mostly reads what a reader sees;
// Revisions and session links are read raw.
//
// Pure: a description in, what is wrong out. check-body.ts decides which PRs this holds (not closed
// ones, Dependabot's or bots').

import { HEADINGS } from './structure.ts';
import { must } from '../lib/must.ts';

/** A tool's marker alone on its line: `<!-- x:y -->`, and `<!-- /x:y -->` ends its block. */
const TOOL_START = /^ *<!-- ([a-z][a-z0-9-]*:[^\s<>]+) -->\s*$/;
/** The headings a description may leave out, by their first name. */
const OPTIONAL = ['Plan', 'Checklist', 'Revisions'];
/** The goal's last words: an issue it closes or is part of, or that there is none. */
const ISSUE =
  /\b(?:closes|part of)\s+\[?(?:(?:[\w.-]{1,100}\/[\w.-]{1,100})?#\d|https?:\/\/\S{1,200}\/issues\/\d)|\bno issues?\b/i;
/** The description's example: a bold paragraph, as the template says. */
const EXAMPLE = /^ {0,3}\*\*Example:?\*\*/m;
/**
 * A Revisions first cell's opening with head `link` (pattern): bold pointer when current. The
 * tool's parser (pr-changes/revisions.ts) and the check build from these, so they accept the same
 * forms.
 */
export const leadBold = (link: string) => `\\*\\*(?:👉 )?${link}\\*\\*`;
export const leadPlain = (link: string) => link;
/**
 * HTML table head link pattern for `where` (`owner/name`): commit link around short code sha. Group
 * 1 is the sha, group 2 its first seven, which the text repeats.
 */
export const htmlLink = (where: string) =>
  `<a href="https://github\\.com/${where}/commit/(([0-9a-f]{7})[0-9a-f]{33})"><code>\\2</code></a>`;
export const htmlLeadBold = (link: string) => `<b>(?:👉 )?${link}</b>`;
export const htmlLeadPlain = (link: string) => link;
/** A head link to a GitHub commit whose sha opens with the seven characters shown, capturing them. */
const ANY_LINK = '\\[`([0-9a-f]{7})`\\]\\(https://github\\.com/[\\w.-]+/[\\w.-]+/commit/\\1[0-9a-f]{33}\\)';
/** The current row in the two-column Markdown table: head link opens the first cell, then `(current)`. */
const CURRENT_BOLD = new RegExp(`^\\|[ \\t]*${leadBold(ANY_LINK)} \\(current\\)`, 'm');
const CURRENT_PLAIN = new RegExp(`^\\|[ \\t]*${leadPlain(ANY_LINK)} \\(current\\)`, 'm');
/** The same in a summary: after `<summary>`, the head link, then `(current)`. */
const SUMMARY_ROW = String.raw`^[ \t]*(?:<details\b[^>]*>\s*)?<summary>\s*`;
/** The same in an earlier PR's HTML table: the row opens `<tr><td …>`. */
const HTML_ROW = String.raw`^[ \t]*<tr><td\b[^>]*>[ \t]*`;
const HTML_ANY = htmlLink('[\\w.-]+/[\\w.-]+');
const CURRENT_HTML_BOLD = new RegExp(`${HTML_ROW}${htmlLeadBold(HTML_ANY)}\\s*\\(current\\)`, 'm');
const CURRENT_HTML_PLAIN = new RegExp(`${HTML_ROW}${htmlLeadPlain(HTML_ANY)}\\s*\\(current\\)`, 'm');
const CURRENT_SUMMARY_BOLD = new RegExp(`${SUMMARY_ROW}${htmlLeadBold(HTML_ANY)}\\s*\\(current\\)`, 'm');
const CURRENT_SUMMARY_PLAIN = new RegExp(`${SUMMARY_ROW}${htmlLeadPlain(HTML_ANY)}\\s*\\(current\\)`, 'm');
/** The old table: its Rev cell says `(current)`, the next cell is the head, whatever it holds. */
const CURRENT_ROW_OLD = /^\|[^|\n[]*\(current\)[^|\n[]*\|([^|\n]*)\|/m;

/** A table under a tool's summary, one pattern per lead: back-references count from their own start. */
const DETAILS_BOLD = new RegExp(
  String.raw`<details\b[^>]*>\s*<summary>\s*${htmlLeadBold(HTML_ANY)}[^\n]*?</summary>[\s\S]*?</details>`,
  'gi',
);
const DETAILS_PLAIN = new RegExp(
  String.raw`<details\b[^>]*>\s*<summary>\s*${htmlLeadPlain(HTML_ANY)}[^\n]*?</summary>[\s\S]*?</details>`,
  'gi',
);

/**
 * The description less what the TOOL's closed `<details>` holds under its summary. So rows there
 * are never read as current. An unclosed or foreign `<details>` stays.
 *
 * `back` maps a position in the result to one in `text`.
 */
function withoutTables(text: string): { text: string; back: (at: number) => number } {
  const passes: { at: number; length: number }[][] = [];
  const left = [DETAILS_BOLD, DETAILS_PLAIN].reduce((t, pattern) => {
    const cuts: { at: number; length: number }[] = [];
    let gone = 0;
    const next = t.replace(
      pattern,
      // Keep up to the summary's end: no capture group of its own, which would shift the link's back-reference.
      (m, ...rest) => {
        const keep = m.indexOf('</summary>') + '</summary>'.length;
        cuts.push({
          at: (rest.at(-2) as number) - gone + keep,
          length: m.length - keep,
        });
        gone += m.length - keep;
        return m.slice(0, keep);
      },
    );
    passes.push(cuts);
    return next;
  }, text);
  return {
    text: left,
    back: (at) =>
      passes.reduceRight((pos, cuts) => pos + cuts.filter((c) => c.at <= pos).reduce((n, c) => n + c.length, 0), at),
  };
}

/**
 * The current revision: first row or summary naming its head, plus `<details>` rows
 * (`revisionRows`). Null with no current row.
 *
 * @param description the description, fenced code aside
 */
function currentRevision(
  description: string,
): { head: string; rows: string[] | null; framed: boolean | undefined } | null {
  // Only the summary decides which revision is current, never the author's table under it. Older
  // shapes are read too, a head plain or without the pointer included.
  const { text, back } = withoutTables(description);
  const found: { index: number; head: string; summary?: number }[] = [];
  for (const re of [CURRENT_BOLD, CURRENT_PLAIN]) {
    const m = re.exec(text);
    if (m) found.push({ index: m.index, head: must(m[1]) });
  }
  for (const re of [CURRENT_HTML_BOLD, CURRENT_HTML_PLAIN]) {
    const m = re.exec(text);
    if (m) found.push({ index: m.index, head: must(m[2]) });
  }
  for (const re of [CURRENT_SUMMARY_BOLD, CURRENT_SUMMARY_PLAIN]) {
    const m = re.exec(text);
    // The summary's own tag: the head link after it holds no `<summary>`, so it is the last one.
    if (m) found.push({ index: m.index, head: must(m[2]), summary: m.index + m[0].lastIndexOf('<summary>') });
  }
  const old = CURRENT_ROW_OLD.exec(text);
  if (old) found.push({ index: old.index, head: must(old[1]) });
  if (found.length === 0) return null;
  const first = found.reduce((a, b) => (b.index < a.index ? b : a));
  const read = first.summary === undefined ? null : revisionRows(description, back(first.summary));
  return { head: first.head, rows: read?.rows ?? null, framed: read?.framed };
}

/**
 * The text of Revisions' current row that names its head, or null.
 *
 * @param description the description, fenced code aside
 */
const currentHead = (description: string) => currentRevision(description)?.head ?? null;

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
function revisionRows(text: string, at: number): { rows: string[]; framed: boolean } | null {
  const from = text.lastIndexOf('\n', at) + 1;
  const lines = text.slice(from).split('\n');
  // The summary may wrap: its rows start after the line that closes it.
  let close = 0;
  // Before the summary tag there is only `<details>`, with no `>` to close one.
  while (!/<\/summary>/i.test(must(lines[close]))) {
    close++;
    if (close === lines.length || blockEnds(must(lines[close]).trim())) return null;
  }
  // A one-line block has no rows: the lines after it are another block's.
  const oneLine = close === 0 && /^\s*<details\b/i.test(must(lines[0])) && /<\/details>\s*$/i.test(must(lines[0]));
  const rows: string[] = [];
  let head = false;
  let rule = false;
  let comment = false;
  for (const raw of oneLine ? [] : lines.slice(close + 1)) {
    const row = raw.trim();
    if (blockEnds(row)) break;
    if (comment || row.startsWith('<!--')) {
      // A comment block ends on the line that holds its `-->`, which is the comment's too.
      comment = !row.includes('-->', comment ? 0 : 4);
      continue;
    }
    if (TABLE_HEAD_LINE.test(row)) head = true;
    if (head && TABLE_RULE_LINE.test(row)) rule = true;
    if (
      row.startsWith('|') &&
      !TABLE_HEAD_LINE.test(row) &&
      !TABLE_RULE_LINE.test(row) &&
      !TABLE_EMPTY_LINE.test(row)
    ) {
      rows.push(row);
    }
  }
  return { rows, framed: head && rule };
}

/** A letter or a digit, of any script. */
const LETTER = /[\p{L}\p{N}]/u;

/**
 * Whether a cell shows text: a letter or digit outside comments, tags, entities, or in code.
 * Dashes, emoji, autolinks and `<img>` tags are empty. No backtracking patterns.
 */
export function holdsText(cell: string) {
  let out = '';
  let code = '';
  let tags = true;
  let comments = true;
  for (let i = 0; i < cell.length;) {
    if (cell[i] === '`') {
      let n = 0;
      while (cell[i + n] === '`') n++;
      const end = findRun(cell, i + n, n);
      if (end !== -1) {
        code += cell.slice(i + n, end);
        i = end + n;
      } else {
        out += cell.slice(i, i + n);
        i += n;
      }
      continue;
    }
    if (comments && cell.startsWith('<!--', i)) {
      const end = cell.indexOf('-->', i + 4);
      if (end !== -1) {
        i = end + 3;
        continue;
      }
      comments = false;
    }
    if (tags && cell[i] === '<' && /[A-Za-z/!?]/.test(cell[i + 1] ?? '')) {
      const end = cell.indexOf('>', i + 1);
      if (end !== -1) {
        i = end + 1;
        continue;
      }
      tags = false;
    }
    out += cell[i++];
  }
  return LETTER.test(code) || LETTER.test(out.replace(/&(?:#\d{1,7}|#x[\da-f]{1,6}|[a-z][a-z\d]{1,31});/gi, ''));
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
/** A change's commit, as a link a reader sees. */
const COMMIT = /\/commit\/[0-9a-f]{7,40}/;
/** A change's slot, the pair the changes tool fills with its commit and files. */
const CHANGE_SLOT = /^pr-changes:change:\d+$/;
/** What the template's example change says. */
const SAMPLE_HEADING = /^ {0,3}### +\d+\.[ \t]+The first change, as a goal\b/i;
const SAMPLE_WHY = /^[ \t]*(?:(?:[-*]|\d+\.)[ \t]*)?Why this change\.[ \t\r]*$/im;
/**
 * The plan table's template row: this PR's row with an empty "What", HTML or the older Markdown.
 */
const SAMPLE_ROW = /<td>\s*<b>\s*<\/b>\s*<\/td>|^\|[^|\n]*\|\s*\*\*this PR\*\*\s*\|\s*\|/im;
const BOX = /\[[ xX]\]\s*No visible UI change/i;
const FENCE = /^ {0,3}(`{3,}|~{3,})/;

/** Whether `line` closes the fence `opener` opened: the same character, at least as long, nothing after. */
function closesFence(line: string, opener: string): boolean {
  return /^ {0,3}(`{3,}|~{3,}) *$/.exec(line)?.[1]?.startsWith(opener) === true;
}

/** The revisions marker pair: each marker is the whole of its line (spaces aside), a line ending allowed. */
const REVISIONS_END = '<!-- /pr-changes:revisions -->';
const REVISIONS_START_LINE = /^([ \t]*)<!-- pr-changes:revisions -->[ \t]*\r?$/gm;
const REVISIONS_END_LINE = /^([ \t]*)<!-- \/pr-changes:revisions -->[ \t]*\r?$/gm;

/**
 * The description with fenced code blanked and everything else kept, endings and offsets included
 * (CRLF's `\r` stays), so positions match.
 */
export function maskFences(body: string) {
  const lines = body.split('\n');
  const out: string[] = [];
  const blank = (line: string) => line.replace(/[^\r]/g, ' ');
  for (let i = 0; i < lines.length; i++) {
    const fence = FENCE.exec(must(lines[i]));
    if (!fence) {
      out.push(must(lines[i]));
      continue;
    }
    // The closing fence: its own character, at least as long, nothing after it. No
    // pattern is built from the opening fence, so nothing in a description is ever
    // read as part of one.
    const closes = (line: string) => {
      const m = /^ {0,3}(`{3,}|~{3,}) *\r?$/.exec(line);
      return m !== null && must(m[1])[0] === must(fence[1])[0] && must(m[1]).length >= must(fence[1]).length;
    };
    out.push(blank(must(lines[i])));
    i++;
    while (i < lines.length && !closes(must(lines[i]))) out.push(blank(must(lines[i++])));
    if (i < lines.length) out.push(blank(must(lines[i])));
  }
  return out.join('\n');
}

/**
 * The revisions marker pair, as tool and check read it: whole lines outside fences. `at` spans one
 * pair in order, else null (none, torn or repeated).
 */
export function revisionsPair(body: string): {
  starts: number[];
  ends: number[];
  at: { from: number; to: number } | null;
} {
  const masked = maskFences(body);
  const find = (line: RegExp) => [...masked.matchAll(line)].map((m) => m.index + must(m[1]).length);
  const starts = find(REVISIONS_START_LINE);
  const ends = find(REVISIONS_END_LINE);
  const clean = starts.length === 1 && ends.length === 1 && must(starts[0]) < must(ends[0]);
  return {
    starts,
    ends,
    at: clean ? { from: must(starts[0]), to: must(ends[0]) + REVISIONS_END.length } : null,
  };
}

/**
 * A description minus fenced code only: renderedLines would drop the table's block and code spans.
 */
function withoutFences(body: string | null | undefined) {
  const lines = (body ?? '').replace(/\r\n?/g, '\n').split('\n');
  const kept: string[] = [];
  for (let i = 0; i < lines.length; i++) {
    const fence = FENCE.exec(must(lines[i]));
    if (!fence) {
      kept.push(must(lines[i]));
      continue;
    }
    i++;
    while (i < lines.length && !closesFence(must(lines[i]), must(fence[1]))) i++;
  }
  return kept.join('\n');
}

/**
 * What a reader sees, as lines: fences, comment blocks, tools' marker blocks, code spans and inline
 * comments gone. Nothing backtracks. With `keepTools`, a tool's block stays as `@@tool:<key>@@`.
 *
 * @param body
 * `onBlock` hears each complete tool block skipped: key, lines, position.
 *
 * @param options
 */
export function renderedLines(
  body: string | null | undefined,
  {
    keepTools = false,
    onBlock,
  }: { keepTools?: boolean; onBlock?: (key: string, inner: string[], at: number) => void } = {},
): string[] {
  const lines = (body ?? '').replace(/\r\n?/g, '\n').split('\n');
  const kept: string[] = [];
  let endOf: ((key: string, after: number) => number) | undefined;
  for (let i = 0; i < lines.length; i++) {
    const line = must(lines[i]);
    const fence = FENCE.exec(line);
    if (fence) {
      i++;
      while (i < lines.length && !closesFence(must(lines[i]), must(fence[1]))) i++;
      kept.push('');
      continue;
    }
    const tool = TOOL_START.exec(line);
    if (tool) {
      endOf ??= endMarkers(lines);
      const j = endOf(must(tool[1]), i);
      if (j < lines.length) {
        onBlock?.(must(tool[1]), lines.slice(i + 1, j), kept.length);
        i = j;
        kept.push(keepTools ? `@@tool:${tool[1]}@@` : '');
        continue;
      }
    }
    if (/^ {0,3}<!--/.test(line)) {
      let j = i;
      while (j < lines.length && !must(lines[j]).includes('-->', j === i ? line.indexOf('<!--') + 4 : 0)) j++;
      const rest =
        j < lines.length
          ? must(lines[j]).slice(must(lines[j]).indexOf('-->', j === i ? line.indexOf('<!--') + 4 : 0) + 3)
          : '';
      i = j;
      kept.push(rest);
      continue;
    }
    // A literal marker typed by hand is only text.
    kept.push(keepTools ? line.replaceAll('@@', '@ @') : line);
  }
  return inline(kept);
}

/**
 * Reads end-marker lines once. Returns the first `<!-- /key -->` line after `after`, else
 * `lines.length`, fences included. A scan per start marker was quadratic (ci#157); `after` only
 * grows.
 */
function endMarkers(lines: string[]): (key: string, after: number) => number {
  // Every end marker opens so, and only its key and its close follow: `end` below.
  const open = '<!-- /';
  const end = (key: string) => `${open}${key} -->`;
  const ends: Map<string, { at: number[]; next: number }> = new Map();
  lines.forEach((line, n) => {
    const text = line.trim();
    const found = ends.get(text);
    if (found) found.at.push(n);
    else ends.set(text, { at: [n], next: 0 });
  });
  return (key, after) => {
    const found = ends.get(end(key));
    if (!found) return lines.length;
    while ((found.at[found.next] ?? Infinity) <= after) found.next++;
    return found.at[found.next] ?? lines.length;
  };
}

/**
 * Code spans and inline comments gone, a paragraph (lines up to a blank one)
 * at a time.
 */
function inline(lines: string[]): string[] {
  const out: string[] = [];
  let start = 0;
  for (let i = 0; i <= lines.length; i++) {
    // A tool's marker line ends a paragraph, as the blank line it stands for does.
    const marker = i < lines.length && must(lines[i]).startsWith('@@tool:');
    if (i < lines.length && must(lines[i]).trim() !== '' && !marker) continue;
    const paragraph = lines.slice(start, i);
    out.push(...(paragraph.length ? withoutSpans(paragraph) : []));
    if (i < lines.length) out.push(must(marker ? lines[i] : ''));
    start = i + 1;
  }
  return out;
}

/**
 * A paragraph's lines with its code spans and closed comments removed
 * (newlines kept, so line numbers hold).
 */
function withoutSpans(paragraph: string[]): string[] {
  const text = paragraph.join('\n');
  let out = '';
  // With no `-->` after one unclosed `<!--`, none follows a later one:
  // searching from each was quadratic (ci#157).
  let unclosed = false;
  for (let at = 0; at < text.length;) {
    if (text[at] === '`') {
      let n = 0;
      while (text[at + n] === '`') n++;
      const close = findRun(text, at + n, n);
      if (close === -1) {
        out += text.slice(at, at + n);
        at += n;
      } else {
        out += text.slice(at, close + n).replace(/[^\n]/g, '');
        at = close + n;
      }
    } else if (text.startsWith('<!--', at)) {
      const end = unclosed ? -1 : text.indexOf('-->', at + 4);
      if (end === -1) {
        unclosed = true;
        out += '<';
        at += 1;
      } else {
        out += text.slice(at, end + 3).replace(/[^\n]/g, '');
        at = end + 3;
      }
    } else {
      out += text[at++];
    }
  }
  return out.split('\n');
}

/**
 * Where a run of exactly `n` backticks starts, from `from`, or -1.
 */
function findRun(text: string, from: number, n: number) {
  for (let at = text.indexOf('`', from); at !== -1; at = text.indexOf('`', at)) {
    let len = 0;
    while (text[at + len] === '`') len++;
    if (len === n) return at;
    at += len;
  }
  return -1;
}

/**
 * A heading's text or null, allowing three indent spaces, dropping closing hashes and trailing
 * space.
 *
 * @param line
 * @param level 2 or 3
 */
function headingText(line: string, level: number) {
  let at = 0;
  while (line[at] === ' ') at++;
  if (at > 3 || !line.startsWith('#'.repeat(level), at) || line[at + level] !== ' ') return null;
  let end = line.length;
  while (/\s/.test(must(line[end - 1]))) end--;
  let hashes = end;
  while (line[hashes - 1] === '#') hashes--;
  if (line[hashes - 1] === ' ') end = hashes - 1;
  // Whatever the heading's text is (empty included, which names no heading).
  return line.slice(at + level, end).trim();
}

/**
 * @param name a heading's text
 * @returns its place in HEADINGS, or -1
 */
const place = (name: string): number => HEADINGS.findIndex((names) => names.includes(name));

/**
 * What is wrong with a Plan's table. Must be template HTML: GitHub shades even rows, so one
 * `<tbody>` per step. Only this PR's starts `<tr></tr>`.
 *
 * @param plan the Plan section
 */
function planTableProblems(plan: string): string[] {
  if (plan.split('\n').some((l) => /^[ \t]*\|.*\|[ \t]*$/.test(l)) || !/<table\b/i.test(plan)) {
    return [
      "write the Plan as the template's HTML table, not a Markdown one: GitHub shades every other row of a Markdown table, and only this PR's row of the template's",
    ];
  }
  const found: string[] = [];
  const bodies = [...plan.matchAll(/<tbody>([\s\S]*?)<\/tbody>/gi)].map((m) => m[1]);
  if (bodies.some((b) => [...must(b).matchAll(/<tr>\s*<td/gi)].length > 1)) {
    found.push("put each step in its own `<tbody>`, as the template's table does");
  }
  if (bodies.filter((b) => /^\s*<tr>\s*<\/tr>/i.test(must(b))).length !== 1) {
    found.push("start this PR's `<tbody>`, and only that one, with an empty `<tr></tr>`: it is what shades the row");
  }
  return found;
}

/** A GIF's block: the tool wrote a recording for this scenario. */
const GIF_KEY = /^pr-gif:/;
/** A screen's slot, put under a change for visual review (never its main block). */
const SLOT_KEY = /^describe:visual-review:/;
/** A GIF still a local path: gh didn't attach it. */
const LOCAL_GIF = /\]\(\.\/pr-gif\//;
/** The first line of a block PR GIFs marked stale. */
const STALE_BLOCK = /^\*\*Not updated for `[0-9a-f]{7,40}`: /;
/** A numbered change's heading (from before the tool wrote each change's title). */
const NUMBERED = /^ {0,3}### +(\d+)\.[ \t]+\S/;

/**
 * Problems in GIF and screen blocks. `describe:visual-review` is skipped: its upload edit
 * (BOT_PR_TOKEN, ci#144) runs this check with it half-written.
 *
 * @param blocks every complete tool block
 * @param found the known headings
 * @param lines what a reader sees
 */
function pictureProblems(
  blocks: { key: string; inner: string[]; at: number }[],
  found: { at: number; line: number }[],
  lines: string[],
): string[] {
  const problems: string[] = [];
  const changes = found.find((f) => f.at === 2);
  const after = changes ? found.find((f) => f.line > changes.line && f.at !== 2) : undefined;
  const end = after ? after.line : lines.length;
  const heading = changes ? lines.findIndex((l, i) => i > changes.line && NUMBERED.test(l)) : -1;
  // A change starts at its numbered heading, or at its pair when it has none.
  const slot = changes ? blocks.find((b) => CHANGE_SLOT.test(b.key) && b.at > changes.line && b.at < end) : undefined;
  const first = Math.min(...[heading, slot?.at ?? -1].filter((at) => at !== -1), Infinity);
  const own = blocks.filter((b) => GIF_KEY.test(b.key) || SLOT_KEY.test(b.key));
  for (const { key, inner, at } of own) {
    const gif = GIF_KEY.test(key);
    const what = gif ? 'GIF' : 'screen';
    if (gif && inner.some((l) => LOCAL_GIF.test(l))) {
      problems.push(
        `the GIF for \`${key.slice(7)}\` didn't attach, so it is still a local path: re-run PR GIFs for it`,
      );
    }
    if (gif && STALE_BLOCK.test(inner.find((l) => l.trim() !== '') ?? '')) {
      problems.push(
        `the GIF for \`${key.slice(7)}\` is marked "Not updated": its latest recording failed, so it shows old behaviour. Re-run PR GIFs for it`,
      );
    }
    if (at < first || at >= end) {
      problems.push(
        `put the ${what} block \`${key}\` under the change it belongs to: add an empty \`<!-- ${key} -->\` and \`<!-- /${key} -->\` pair there (a ${what} at the top or the very end belongs to no change), then ${
          gif
            ? 'push or re-run PR GIFs: it moves its own block in (a block you attached by hand is left, so move that one yourself)'
            : 'push: visual review fills it on its next run'
        }`,
      );
    }
  }
  const seen = new Set();
  for (const { key } of own) {
    if (seen.has(key)) continue;
    seen.add(key);
    if (own.filter((b) => b.key === key).length > 1) {
      problems.push(
        `keep one \`${key}\` block: it appears twice, and the tool fills only one of them (an empty pair next to the tool's own block is moved into on the next run of PR GIFs)`,
      );
    }
  }
  return problems;
}

/** What the PR event says about the PR's heads. */
export type PrEvent = {
  /** a push moved the head (`synchronize`) */
  pushed?: boolean;
};

/**
 * What is wrong with the description's Revisions marker pair, for a PR that has
 * had more than one head.
 */
function revisionsProblems(body: string | null | undefined, { pushed = false }: PrEvent): string[] {
  // Only a push event proves a second head, whatever the PR's commit count.
  if (!pushed) return [];
  const found = revisionsPair(body ?? '');
  if (found.starts.length === 0 && found.ends.length === 0) {
    return [
      'this PR has had more than one head, but its description has no `<!-- pr-changes:revisions -->` and `<!-- /pr-changes:revisions -->` pair, each marker alone on its line and outside code (the template has it, after the checklist): keep it, empty. The changes tool writes the Revisions table only inside it, and puts a missing pair back when a push moves the head',
    ];
  }
  if (!found.at) {
    return [
      'keep exactly one `<!-- pr-changes:revisions -->` and `<!-- /pr-changes:revisions -->` pair, in that order, each marker alone on its line and outside code: the changes tool writes the Revisions table only inside a clean pair',
    ];
  }
  if (currentHead(withoutFences(body)) === null) {
    return [
      "update Revisions: this push moved the PR's head and the table has no current row for it yet (the changes tool writes it, and its edit runs this check again; a fork's author adds the row by hand)",
    ];
  }
  return [];
}

/**
 * What is wrong with a description, each as a sentence that says how to fix it.
 *
 * @param body
 * @param head the PR's head sha, when known: Revisions' current row must name it
 * @param event what the PR event says about the PR's heads
 */
export function bodyProblems(body: string | null | undefined, head?: string, event: PrEvent = {}): string[] {
  const blocks: { key: string; inner: string[]; at: number }[] = [];
  const lines = renderedLines(body, {
    onBlock: (key, inner, at) => blocks.push({ key, inner, at }),
  });
  // The same lines with each tool's block kept as a marker, line for line.
  const withTools = renderedLines(body, { keepTools: true });
  const found: { at: number; line: number; name: string }[] = [];
  lines.forEach((text, line) => {
    const name = headingText(text, 2);
    if (name !== null && place(name) !== -1) found.push({ at: place(name), line, name });
  });
  const problems: string[] = [];
  // Threads and sessions stay out of public descriptions (only the hidden
  // attribution comment stays), so these lines fail.
  (body ?? '').split('\n').forEach((text) => {
    if (/^\s*_?Requested by\b/.test(text)) {
      problems.push(
        'remove the visible "Requested by … · project thread" line (keep only the hidden attribution comment)',
      );
    }
    if (/https?:\/\/claude\.ai\/code\/(?:session_|project\/|[^\s)]*[?&]thread=)/.test(text)) {
      problems.push('remove the claude.ai session or project-thread link (keep only the hidden attribution comment)');
    }
  });
  HEADINGS.forEach((names, at) => {
    const n = found.filter((f) => f.at === at).length;
    const wanted = names.map((name) => `\`## ${name}\``).join(' or ');
    if (n === 0 && !OPTIONAL.includes(must(names[0]))) problems.push(`add the heading ${wanted}`);
    if (n > 1) problems.push(`keep one ${wanted} heading, not ${n}`);
  });
  // Text after Revisions is fine: visual review's fingerprint goes at the end.
  if (found.some((f, i) => i > 0 && f.at < must(found[i - 1]).at)) {
    problems.push("put the headings in the template's order: Goal, Plan, Changes, Checklist, Revisions");
  }
  /**
   * The lines under a heading, up to the next known one.
   */
  const section = (at: number, source: string[] = lines) => {
    const from = found.find((f) => f.at === at);
    if (!from) return [];
    const next = found.find((f) => f.line > from.line && f.at !== at);
    return source.slice(from.line + 1, next ? next.line : undefined);
  };
  if (found.some((f) => f.at === 0) && section(0).join('').trim() === '') {
    problems.push('write the goal (or the problem) under the first heading: a sentence of what this gives whom');
  }
  const goal = section(0).join('\n');
  if (goal.trim() !== '' && !ISSUE.test(goal)) {
    problems.push(
      "say the goal's issue: `Closes #N`, or `Part of #N` when the issue is bigger than this PR (`owner/repo#N` or a link will do); or say there is no issue",
    );
  }
  // Asked of every PR, so no one has to judge which need one (ci#101).
  if (found.some((f) => f.at === 0) && !EXAMPLE.test(`${goal}\n${section(2).join('\n')}`)) {
    problems.push(
      'add an `**Example**` paragraph, under the goal or problem or under the change it belongs to: the simplest case that shows the change, or, when there is no behavior to show, `**Example:** none,` and why',
    );
  }
  problems.push(...pictureProblems(blocks, found, lines));
  const changesHeading = found.find((f) => f.at === 2);
  if (changesHeading) {
    const changes = section(2);
    const kept = section(2, withTools);
    const headings: { at: number; n: number }[] = [];
    const pairs: { at: number; n: number }[] = [];
    kept.forEach((l, i) => {
      const heading = NUMBERED.exec(l);
      if (heading) headings.push({ at: i, n: Number(heading[1]) });
      const slot = /^@@tool:pr-changes:change:([1-9]\d*)@@$/.exec(l);
      if (slot) pairs.push({ at: i, n: Number(slot[1]) });
    });
    // A change starts at its pair, or at an older numbered heading above it matching the pair's
    // number. A numbered sub-heading in a why (`### 1. Steps`) is no change. Without pairs, headings
    // are the changes.
    const starts = pairs.length
      ? pairs.map(({ at, n }, i) => {
          const lead = headings.findLast((h) => h.at < at && h.at > (pairs[i - 1]?.at ?? -1) && h.n === n);
          return { from: lead?.at ?? at, n, led: lead !== undefined };
        })
      : headings.map(({ at, n }) => ({ from: at, n, led: true }));
    // `at` and the lines here index alike, from the line after the Changes heading.
    const base = changesHeading.line + 1;
    starts.forEach(({ from, n, led }, i) => {
      const to = starts[i + 1]?.from;
      const part = kept.slice(from, to);
      const slots = blocks.filter(
        (b) => CHANGE_SLOT.test(b.key) && b.at >= base + from && b.at < base + (to ?? kept.length),
      );
      const filled = slots.some((b) => b.inner.join('').trim() !== '');
      if (!filled && !COMMIT.test(part.join('\n'))) {
        problems.push(
          slots.length > 0
            ? `under change ${n}, its \`<!-- pr-changes:change:${n} -->\` pair is empty: the changes tool fills it with the commit and files on the next push, or link the commit yourself`
            : `under change ${n}, add its commit: the empty marker pair \`<!-- pr-changes:change:${n} -->\` with \`<!-- /pr-changes:change:${n} -->\` (the changes tool fills it), or a link to the commit`,
        );
      }
      // The tool writes the title; the why is the author's, under the pair.
      if (!led && !part.some((l) => l.trim() !== '' && !l.startsWith('@@tool:'))) {
        problems.push(
          `under change ${n}, write why: bullets (or numbered steps) under its \`<!-- pr-changes:change:${n} -->\` pair, since the changes tool writes only the title, the commit and the files`,
        );
      }
    });
    // With no heading numbers, the pair's number is the change's identity:
    // the Nth commit goes in pair N.
    if (starts.every((st) => !st.led) && pairs.some((pr, i) => pr.n !== i + 1)) {
      problems.push(
        `number the change pairs 1, 2, 3… in the order they appear (they are ${pairs.map((pr) => pr.n).join(', ')}): the changes tool puts the Nth commit in the pair numbered N`,
      );
    }
    if (starts.length === 0) {
      problems.push(
        'under `## Changes`, add a change: an empty `<!-- pr-changes:change:1 -->` and `<!-- /pr-changes:change:1 -->` pair, each marker alone on its line (the changes tool writes its title, commit and files), then why in bullets under it',
      );
    }
    if (changes.some((l) => SAMPLE_HEADING.test(l)) || SAMPLE_WHY.test(changes.join('\n'))) {
      problems.push(
        'replace the template\'s sample change (its "Why this change." line, or a heading `### 1. The first change, as a goal`) with your own',
      );
    }
  }
  const plan = section(1).join('\n');
  if (found.find((f) => f.at === 1)?.name === 'Plan') problems.push(...planTableProblems(plan));
  if (SAMPLE_ROW.test(plan)) {
    problems.push(
      "fill in or delete the plan table's template row, or delete the Plan section for a PR that isn't a step of a plan",
    );
  }
  const current = head ? currentRevision(withoutFences(body)) : null;
  if (head && current && !current.head.toLowerCase().includes(head.slice(0, 7).toLowerCase())) {
    problems.push(
      `update Revisions: its current row names another commit than this PR's head, \`${head.slice(0, 7)}\` (add a row for the head, or fix the row)`,
    );
  } else if (head && current?.rows) {
    // Only a `<details>` revision naming the head: a stale one is the problem above.
    problems.push(...revisionRowProblems(current.rows, head));
    if (current.rows.length > 0 && !current.framed) {
      problems.push(
        `put the header \`| What changed | Why |\` and the rule \`| --- | --- |\` above the rows of Revisions' current revision, \`${head.slice(0, 7)}\`: without them GitHub shows the rows as plain text, not a table`,
      );
    }
  }
  problems.push(...revisionsProblems(body, event));
  if (BOX.test(lines.join('\n'))) {
    problems.push('delete the "No visible UI change" box: visual review decides whether a screen changed');
  }
  return problems;
}
