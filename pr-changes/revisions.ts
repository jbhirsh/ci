// The Revisions of a PR's description (ci#111). Once a PR's head moves, the tool writes a
// `<details>` block per revision, newest open, between `<!-- pr-changes:revisions -->` markers. The
// author writes the rows: the tool never derives one from a commit, since this repo squashes. The
// description check (pr-template/body.ts) reads the `(current)` one.
//
// The block is the author's to edit, so it is parsed, never trusted. Pure: texts in, texts out.
// revisions-run.ts reads and writes GitHub.

import { htmlLeadBold, htmlLeadPlain, htmlLink, leadBold, leadPlain, revisionsPair } from '../pr-template/body.ts';
import { TABLE_EMPTY_LINE, TABLE_HEAD_LINE, TABLE_RULE_LINE } from '../pr-template/tables.ts';
import { blocks, escape, ownBlock } from './changes.ts';
import { must } from '../lib/must.ts';

/** The most characters the Revisions block holds. */
export const REVISIONS_BUDGET = 12_000;
/** The most characters of the goal's first sentence, which revision 1's first row copies. */
const WHY_CHARS = 200;

const HEADING = '## Revisions';
const TABLE_HEAD = '| What changed | Why |';
const TABLE_RULE = '| --- | --- |';
/** A row-less revision's row, for the author to fill (read as no row, so rewritten till filled). */
const PLACEHOLDER = '|  |  |';
const REV = /^([1-9]\d{0,5})( \(current\))?$/;
const OMITTED = /^_(\d{1,6}) earlier revisions? left out to stay under GitHub's limit\._$/;
const CAPPED =
  /^_(\d{1,6}) earlier heads? (?:is|are) not listed: the (?:table|list) keeps the first head and the latest ones\._$/;

/** One revision of the PR. */
export type Row = {
  /** its place from the oldest, 1 up (read from an old table's Rev cell, else counted) */
  rev: number;
  current: boolean;
  /** the revision's head, 40 hex */
  sha: string;
  /**
   * the head before it, 40 hex, which the compare link spans (null for the first, or when gone)
   */
  prev: string | null;
  /** the tool's note, HTML on one line (`Opened`, `rewritten from …`), or '' */
  note: string;
  /** the author's rows of the table, each a line starting `|`, as written */
  rows: string[];
  /** any other line the author typed in the block */
  typed: string[];
};

/** The most heads the first write of a table lists (the first, and the latest of the rest). */
export const HISTORY_HEADS = 20;
/** What a row says when the commits between its head and the one before are gone. */
export const REPLACED = '(commits replaced by a force-push)';
/** What a row says when a range of commits could not be read just now (a rate limit, say). */
export const UNREAD = '(its commits could not be read just now)';
/** What a row adds when none of its commits is on the PR any more. */
export const NO_LONGER = '(none of its commits is on the PR now)';
/** What row 1 says when a force-push replaced the head the PR opened at. */
export const FIRST_KNOWN = "the first head GitHub's record of the PR names (earlier heads were replaced)";

/** one event of a PR's timeline: only `event` and `commit_id` are read */
export type TimelineEvent = Record<string, unknown>;

/**
 * A PR's heads, oldest first: force-push heads, `before` (plain pushes), current. Empty with no
 * force-push named, or under two distinct heads. Consecutive repeats are one.
 */
export function headChain(
  events: readonly TimelineEvent[],
  { head, before }: { head: string; before: string | null },
): string[] {
  // The timeline names only force-pushed heads (`head_ref_force_pushed`). Plain pushes between them
  // are one revision. A replaced opening head is lost. Row 1 says `Opened` when no force-push
  // preceded its head.
  return headHistory(events, { head, before }).chain;
}

/**
 * `headChain`, plus whether a force-push made its first head, rather than opening `before`.
 */
export function headHistory(
  events: readonly TimelineEvent[],
  { head, before }: { head: string; before: string | null },
): { chain: string[]; fromTimeline: boolean } {
  const sha = /^[0-9a-f]{40}$/;
  const ids: string[] = [];
  for (const e of events as readonly (TimelineEvent | null)[]) {
    if (e?.event !== 'head_ref_force_pushed' || typeof e.commit_id !== 'string') continue;
    const id = e.commit_id.toLowerCase();
    if (sha.test(id) && ids[ids.length - 1] !== id) ids.push(id);
  }
  if (ids.length === 0 || !sha.test(head)) return { chain: [], fromTimeline: false };
  const chain = ids[ids.length - 1] === head ? ids.slice(0, -1) : ids;
  const fromTimeline = chain.length > 0;
  if (before !== null && sha.test(before) && chain[chain.length - 1] !== before) chain.push(before);
  if (chain[chain.length - 1] !== head) chain.push(head);
  return chain.length >= 2 ? { chain, fromTimeline } : { chain: [], fromTimeline: false };
}

/**
 * Which heads are written, numbered by chain position: all up to `max`, else the first and the
 * latest `max - 1`.
 */
export function capChain(
  chain: readonly string[],
  max: number = HISTORY_HEADS,
): { kept: { sha: string; rev: number }[]; omitted: number } {
  const all = chain.map((sha, i) => ({ sha, rev: i + 1 }));
  if (all.length <= max) return { kept: all, omitted: 0 };
  return { kept: [must(all[0]), ...all.slice(all.length - (max - 1))], omitted: all.length - max };
}

/** A footer a tool or an author closes a description with: a rule, then one italic line. */
const FOOTER = /\r?\n---[ \t]*(?:\r?\n)+_[^\r\n]*_[ \t]*(?:\r?\n)*$/;

/**
 * The description with the empty revisions pair put in when it has no revisions marker, as
 * `revisionsPair` counts. It goes above the changes tool's index block, else at the end before a
 * footer rule.
 */
export function withPair(body: string): string {
  // Without a pair no block is ever written, silently. A marker is a whole line outside fenced
  // code. A torn or repeated pair is the author's to mend; the tool warns.
  const found = revisionsPair(body);
  if (found.starts.length > 0 || found.ends.length > 0) return body;
  const { start, end } = blocks.markers('revisions');
  const nl = body.includes('\r\n') ? '\r\n' : '\n';
  const pair = `${start}${nl}${end}`;
  const index = ownBlock(body, 'index');
  const footer = FOOTER.exec(body);
  let out: string;
  if (index) {
    const before = body.slice(0, index.from);
    // The pair is lines of its own, even where the index block shares a line with text.
    const lead = before === '' || before.endsWith('\n') ? '' : nl;
    out = `${before}${lead}${pair}${nl}${nl}${body.slice(index.from)}`;
  } else if (footer) {
    out = `${body.slice(0, footer.index).trimEnd()}${nl}${nl}${pair}${nl}${body.slice(footer.index)}`;
  } else {
    out = body.trimEnd() ? `${body.trimEnd()}${nl}${nl}${pair}${nl}` : `${pair}${nl}`;
  }
  // An unclosed trailing fence would hide an appended pair, so put it first.
  return revisionsPair(out).at ? out : `${pair}${nl}${nl}${body}`;
}

/** The content of the Revisions block, read. */
export type Table = {
  /** the revisions, as read */
  rows: Row[];
  /** lines that are no revision, kept below the blocks */
  rest: string[];
  /** how many earlier revisions a past run left out */
  omitted: number;
  /** how many earlier heads the first write didn't list (HISTORY_HEADS) */
  capped?: number;
};

/**
 * Makes comment openers, closers and bogus ones (`<!x`, `<?x`, `</ x`) inert.
 */
export const inert = (text: string) =>
  text
    // Letterless `<!`, `<?`, `</` start bogus comments to the first `>`. Like `<!--`, they swallow
    // `</details>`.
    .replace(/<(?=[!?]|\/(?![A-Za-z]))/g, '&lt;')
    .replace(/--!?>/g, (m) => m.slice(0, -1) + '&gt;');

/** A tag that would end a revision's block, a cell or the table, or open one. */
const STRUCTURAL = /<(?=\/?(?:table|thead|tbody|tfoot|tr|td|th|colgroup|col|caption|details|summary)\b)/gi;

/**
 * One line as kept: U+2028 and U+2029 become spaces (they break the check's `^`, not GitHub).
 * Comments and block tags are made harmless. Escapes read back unchanged and aren't re-escaped.
 */
const lineText = (text: string) =>
  inert(text.replace(/\s+/g, (run) => (/[\r\n\u2028\u2029]/.test(run) ? ' ' : run)).trim()).replace(STRUCTURAL, '&lt;');

/**
 * Defuses typed `(current)` the check would misread, with a zero-width space. A line already
 * defused is left alone.
 */
const defusedRow = (line: string) =>
  line
    .replace(/^(\|?[ \t]*(?:\*\*)?(?:👉 )?\[`[0-9a-f]{7}`\]\([^)]*\)(?:\*\*)?\s*)\(current\)/, '$1(current\u200b)')
    // The old four-column table's current row: `(current)` in its first cell, a head link in the next.
    .replace(/^(\|[^|\n[]*)(\|[ \t]*\[`[0-9a-f]{7}`\])/, (match: string, first: string, second: string) =>
      /\(current\)/.test(first) ? `${first.replace(/\(current\)/g, '(current\u200b)')}${second}` : match,
    );

/**
 * A two-cell row as GitHub reads it: extras join the last (pipes escaped), else empty. Two cells
 * stay as they are.
 *
 * @param row a line starting `|`
 */
const twoCells = (row: string) => {
  const inner = row.replace(/^\|/, '').replace(/(?<!\\)\|\s*$/, '');
  const parts = inner.split(/(?<!\\)\|/);
  if (parts.length === 2 || inner.trim() === '') return row;
  const first = (parts[0] ?? '').trim();
  const rest = parts
    .slice(1)
    .map((c) => c.trim())
    .join(' \\| ');
  return `| ${first} | ${rest} |`.replace(/(?<! ) {2,}\|$/, ' |');
};

/** A `|` in a table cell the author didn't escape: it would end the cell. */
const cellEscape = (text: string) => text.replace(/(?<!\\)\|/g, '\\|');

/**
 * @param line a line starting `|`
 * @returns its cells, trimmed
 */
function cells(line: string): string[] {
  const inner = line.replace(/^\|/, '').replace(/(?<!\\)\|\s*$/, '');
  return inner.split(/(?<!\\)\|/).map((c) => c.trim());
}

/**
 * Unbolds a current row's What cell (`<br>` lines), one layer each. Escaped output has no own `**`.
 */
function markdownLines(what: string, bold: boolean): string[] {
  return what
    .split('<br>')
    .map((l) => (bold && /^\*\*[\s\S]+\*\*$/.test(l) ? l.slice(2, -2) : l))
    .map((l) => lineText(l))
    .filter((l) => l !== '');
}

/** What the tool wrote on a revision's lines that is a note of its own, not a commit. */
const TOOL_NOTES = new Set([REPLACED, UNREAD, NO_LONGER, FIRST_KNOWN]);
const COMPARE_LINE =
  /^(?:\[[^\]]*\]\(|<a href=")https:\/\/github\.com\/[^")]*\/compare\/([0-9a-f]{40})\.\.\.([0-9a-f]{40})(?:\)|"[^>]*>[\s\S]*<\/a>)$/;

/**
 * Converts an old revision. Notes and compare-link head go to the summary. Other What lines join
 * row 1 with `<br>` (`—` if none).
 *
 * @param what the lines of What, each already one line
 * @param why
 * @param sha the revision's head
 */
function fromOld(
  what: readonly string[],
  why: string,
  sha: string,
): { prev: string | null; note: string; rows: string[] } {
  let prev: string | null = null;
  const notes: string[] = [];
  const keep: string[] = [];
  for (const line of what) {
    const compare = COMPARE_LINE.exec(line);
    if (compare) prev = must(compare[2] === sha ? compare[1] : prev);
    else if (line === 'Opened' || /^rewritten\b/.test(line) || TOOL_NOTES.has(line)) {
      notes.push(lineText(line.replace(/`([^`]*)`/g, '<code>$1</code>')));
    } else keep.push(line);
  }
  const rows =
    keep.length === 0 && why === '' ? [] : [`| ${keep.map(cellEscape).join('<br>') || '—'} | ${cellEscape(why)} |`];
  return { prev, note: notes.join(' '), rows: rows.map((r) => twoCells(defusedRow(r))) };
}

/** The lines of the old HTML table's frame, which the tool no longer writes. */
const FRAME =
  /^(?:(?:<\/?(?:table|thead|tbody|tfoot|colgroup|col)\b[^>]*>\s*)+|<thead\b[\s\S]*<\/thead>|<tr>\s*<th\b[\s\S]*<\/tr>)$/i;
/** A row of one cell across the old HTML table, which holds a revision's next line. */
const MORE = /^[ \t]*<tr>\s*<td\b[^>]*>([\s\S]*?)<\/td>\s*<\/tr>$/;
// Header, rule and empty row (TABLE_*_LINE) come from pr-template/body.ts, matching the check.
/** A Markdown table's header line, old or current, never kept as a typed line. */
const OLD_FRAME_LINE = /^\|\s*(?:Rev|What changed)\s*\|/;

/** What a revision's summary line holds. */
export type Summary = {
  /** the head link's sha */
  sha: string;
  /** whether `(current)` follows the head link */
  current: boolean;
  /** the compare link's old head, when there is one */
  from?: string;
  /** the compare link's new head */
  to?: string;
  /**
   * what follows ` · ` after the head link, `(current)` and compare link, trimmed, `''` if none
   */
  note?: string;
};

/**
 * Reads summary lines with `where` (escaped repo) head links. It scans, as one pattern was cubic
 * (ci#157). A compare link followed by text without ` · ` reads as a note.
 */
export function summaryReader(where: string): (label: string) => Summary | null {
  const html = htmlLink(where);
  const leads = [htmlLeadBold(html), htmlLeadPlain(html)].map((lead) => new RegExp(String.raw`^<summary>\s*${lead}`));
  const current = /\s*\(current\)/y;
  const compare = new RegExp(
    String.raw`\s*·\s*<a href="https://github\.com/${where}/compare/([0-9a-f]{40})\.\.\.([0-9a-f]{40})">compare <code>[0-9a-f]{7}…[0-9a-f]{7}</code></a>`,
    'y',
  );
  const dot = /\s*·/y;
  const END = '</summary>';
  /** What `pattern` (sticky) matches in `text` at `from`, or null. */
  const read = (pattern: RegExp, text: string, from: number) => {
    pattern.lastIndex = from;
    return pattern.exec(text);
  };
  /**
   * What is left from `from`: a note after ` · ` (`''` if blank), `undefined` if only spaces, else
   * null.
   */
  const tail = (middle: string, from: number): { note?: string } | null => {
    const sep = read(dot, middle, from);
    if (sep) return { note: middle.slice(from + sep[0].length).trim() };
    return middle.slice(from).trim() === '' ? {} : null;
  };
  return (label) => {
    if (!label.endsWith(END)) return null;
    const lead = must(leads[0]).exec(label) ?? must(leads[1]).exec(label);
    if (!lead) return null;
    // Between the head link and the closing `</summary>`, which can't overlap: the link ends `a>` or `b>`.
    const middle = label.slice(lead[0].length, -END.length);
    // With `(current)` read, nothing can be read without it: no part after the head starts with it.
    const mark = read(current, middle, 0);
    const from = mark ? mark[0].length : 0;
    const link = read(compare, middle, from);
    // A compare link with something other than a note after it is the note's text instead.
    const after = link && tail(middle, from + link[0].length);
    const rest = after ?? tail(middle, from);
    if (!rest) return null;
    return {
      sha: must(lead[1]),
      current: mark !== null,
      ...(link && after ? { from: link[1], to: link[2] } : {}),
      ...(rest.note === undefined ? {} : { note: rest.note }),
    };
  };
}

/** The patterns a row is read by, for one repo's links. */
function shapesFor(repo: string) {
  // The repo goes into a pattern, so escape every special character, backslash included.
  const where = repo.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const link = `\\[\`([0-9a-f]{7})\`\\]\\(https://github\\.com/${where}/commit/([0-9a-f]{40})\\)`;
  // The old four-column Head cell is just the link. The two-column first
  // cell opens with it, bold with a pointer on the current row.
  const head = new RegExp(`^${link}$`);
  const tail = '( \\(current\\))?(?:<br>([\\s\\S]*))?$';
  const bold = new RegExp(`^${leadBold(link)}${tail}`);
  const plain = new RegExp(`^${leadPlain(link)}${tail}`);
  const html = htmlLink(where);
  // The old HTML table's first row of a revision: its head cell and its why.
  const first = (lead: string) =>
    new RegExp(
      String.raw`^[ \t]*<tr>\s*<td\b[^>]*>\s*${lead}(\s*\(current\))?\s*</td>\s*<td\b[^>]*>([\s\S]*?)</td>\s*</tr>[ \t]*$`,
    );
  const htmlBold = first(htmlLeadBold(html));
  const htmlPlain = first(htmlLeadPlain(html));
  return { head, bold, plain, htmlBold, htmlPlain, readSummary: summaryReader(where) };
}

type Shapes = ReturnType<typeof shapesFor>;

/** A line starting `|` read as one revision's row of the two-column or the old four-column shape, or null. */
function markdownRow(line: string, { head, bold, plain }: Shapes): Row | null {
  const c = cells(line);
  // Two-column shape: the head link opens the first cell; all later
  // cells are the Why (its pipes are author text).
  const asBold = c.length >= 2 ? bold.exec(must(c[0])) : null;
  const lead = asBold ?? (c.length >= 2 ? plain.exec(must(c[0])) : null);
  if (lead && must(lead[2]).startsWith(must(lead[1]))) {
    // Only a row written bold has its What unbolded: a plain row's What is as typed.
    return {
      rev: 0,
      current: lead[3] !== undefined,
      sha: must(lead[2]),
      typed: [],
      ...fromOld(markdownLines(lead[4] ?? '', asBold !== null), lineText(c.slice(1).join(' | ')), must(lead[2])),
    };
  }
  if (c.length >= 4) {
    // The old shape, Rev | Head | What changed | Why, the Why again the rest of the line.
    c.push(c.splice(3).join(' | '));
    const rev = REV.exec(must(c[0]));
    const oldHead = rev ? head.exec(must(c[1])) : null;
    if (rev && oldHead && must(oldHead[2]).startsWith(must(oldHead[1]))) {
      return {
        rev: Number(rev[1]),
        current: rev[2] !== undefined,
        sha: must(oldHead[2]),
        typed: [],
        ...fromOld(markdownLines(must(c[2]), false), lineText(must(c[3])), must(oldHead[2])),
      };
    }
  }
  return null;
}

/** What reading the block has gathered so far. */
type Scan = {
  lines: string[];
  shapes: Shapes;
  rows: Row[];
  rest: string[];
  // What the old HTML table's rows hold, until the lines of a revision are all read.
  old: Map<Row, { what: string[]; why: string }>;
  omitted: number;
  capped: number;
  // The revision the last row of the old HTML table opened, while the rows after it are its lines.
  open: string[] | null;
};

/** Whether a line is what the tool rewrites, so never keeps: heading, old header and rule, empty row. */
const isFrame = (line: string) =>
  line === HEADING || OLD_FRAME_LINE.test(line) || TABLE_RULE_LINE.test(line) || TABLE_EMPTY_LINE.test(line);

function keepLine(scan: Scan, line: string) {
  scan.rest.push(
    inert(line.replace(/[\u2028\u2029]/g, ' '))
      .replace(STRUCTURAL, '&lt;')
      .replace(/\(current\)/g, '(current\u200b)'),
  );
}

/** Takes a note of rows left out, adding its count; false when the line is none. */
function takeCount(scan: Scan, line: string): boolean {
  const note = OMITTED.exec(line);
  if (note) scan.omitted += Number(note[1]);
  const cap = note ? null : CAPPED.exec(line);
  if (cap) scan.capped += Number(cap[1]);
  return Boolean(note ?? cap);
}

/** The last line of a `<details>` opening at `i`: its closing line, the next block's, or the end. */
function detailsEnd(lines: string[], i: number) {
  let end = i;
  while (
    end + 1 < lines.length &&
    !(
      must(lines[end]).trim().toLowerCase() === '</details>' ||
      (end === i && /<\/details>\s*$/i.test(must(lines[end])))
    ) &&
    !/^\s*<details\b/i.test(must(lines[end + 1]))
  ) {
    end++;
  }
  return end;
}

/** A revision's `<details>` block as its row, or null when it isn't one. `opener` is its first line's rest. */
function detailsRow(original: string[], opener: string, { readSummary }: Shapes): Row | null {
  const block = [...original];
  block[0] = opener;
  const at = block.findIndex((l) => l.trim() !== '');
  const label =
    at === -1
      ? ''
      : must(block[at])
          .trim()
          .replace(/<\/details>$/i, '');
  const s = readSummary(label);
  if (!s) return null;
  const row: Row = {
    rev: 0,
    current: s.current,
    sha: s.sha,
    prev: s.from !== undefined && s.to === s.sha ? s.from : null,
    note: s.note === undefined ? '' : lineText(s.note),
    rows: [],
    typed: [],
  };
  for (const l of block.slice(at + 1)) takeBlockLine(row, l);
  return row;
}

function takeBlockLine(row: Row, l: string) {
  const t = l.trim().toLowerCase() === '</details>' ? '' : l.trim();
  if (t === '' || TABLE_HEAD_LINE.test(t) || TABLE_RULE_LINE.test(t) || TABLE_EMPTY_LINE.test(t)) return;
  if (t.startsWith('|')) row.rows.push(twoCells(defusedRow(lineText(t))));
  else row.typed.push(defusedRow(lineText(t)));
}

/** Reads the `<details>` at `i`: the line it ends on, or `i` when it is no revision and is kept. */
function takeDetails(scan: Scan, i: number, opener: string): number {
  scan.open = null;
  const end = detailsEnd(scan.lines, i);
  const row = detailsRow(scan.lines.slice(i, end + 1), opener, scan.shapes);
  if (!row) {
    // Not a revision: keep the opener and read on, leaving swallowed lines unchanged.
    keepLine(scan, must(scan.lines[i]).trim());
    return i;
  }
  scan.rows.push(row);
  return end;
}

/** The old HTML row from line `i`, to its `</tr>`, the next row or the table's end. */
function htmlRowAt(lines: string[], i: number) {
  let end = i;
  let text = must(lines[i]).trimEnd();
  while (
    !text.endsWith('</tr>') &&
    end + 1 < lines.length &&
    !/^\s*<(?:tr|\/?tbody|\/table)\b/i.test(must(lines[end + 1]))
  ) {
    end++;
    text += `\n${must(lines[end]).trimEnd()}`;
  }
  return { text, end };
}

/** Starts the revision an old table's first row holds. */
function openOldRow(scan: Scan, h: RegExpExecArray) {
  const row: Row = {
    rev: 0,
    current: h[3] !== undefined,
    sha: must(h[1]),
    prev: null,
    note: '',
    rows: [],
    typed: [],
  };
  // Blank lines in a cell were two paragraphs: kept as a break.
  const why = must(h[4])
    .trim()
    .replace(/\r\n?|[\u2028\u2029]/g, '\n')
    .replace(/\s+/g, (run) => (run.indexOf('\n') === run.lastIndexOf('\n') ? run : '<br><br>'));
  const entry = { what: [] as string[], why: lineText(why) };
  scan.old.set(row, entry);
  scan.rows.push(row);
  scan.open = entry.what;
}

/** Reads the old table's row at `i`: its last line, or null when it isn't the table's. */
function takeHtmlRow(scan: Scan, i: number): number | null {
  const { text, end } = htmlRowAt(scan.lines, i);
  const { htmlBold, htmlPlain } = scan.shapes;
  const h = text.endsWith('</tr>') ? (htmlBold.exec(text) ?? htmlPlain.exec(text)) : null;
  if (h) {
    openOldRow(scan, h);
    return end;
  }
  const more = MORE.exec(text);
  if (!more || !scan.open) return null;
  const what = lineText(must(more[1]));
  if (what !== '') scan.open.push(what);
  return end;
}

/** Reads the line at `i`, and returns the last line it took. */
function takeLine(scan: Scan, i: number): number {
  const line = must(scan.lines[i]).trim();
  if (line === '' || isFrame(line)) return i;
  if (FRAME.test(line) || takeCount(scan, line)) {
    scan.open = null;
    return i;
  }
  const details = /^<details\b[^>]*>(.*)$/i.exec(line);
  if (details) return takeDetails(scan, i, must(details[1]));
  const end = line.startsWith('<tr') ? takeHtmlRow(scan, i) : null;
  if (end !== null) return end;
  scan.open = null;
  const row = line.startsWith('|') ? markdownRow(line, scan.shapes) : null;
  if (row) scan.rows.push(row);
  else keepLine(scan, line);
  return i;
}

/**
 * Reads the content between the block's markers: the tool's `<details>` blocks and earlier PRs'
 * shapes.
 * What the author typed is never destroyed.
 *
 * @param inner
 * @param repo `owner/name`: a head link must point here
 */
export function parseTable(inner: string, repo: string): Table {
  // The next write converts older shapes: ci#132's HTML, ci#126's two-column, the four-column. Remove
  // those readers once no open PR holds one. Numbers count from the oldest.
  const scan: Scan = {
    lines: inner.split(/\r?\n/),
    shapes: shapesFor(repo),
    rows: [],
    rest: [],
    old: new Map(),
    omitted: 0,
    capped: 0,
    open: null,
  };
  for (let i = 0; i < scan.lines.length; i++) i = takeLine(scan, i);
  const { rows, rest, omitted, capped } = scan;
  for (const [row, { what, why }] of scan.old) Object.assign(row, fromOld(what, why, row.sha));
  // New shapes number no rows: place from the oldest, keeping row 1 when
  // a note says some were left out.
  const gap = omitted + capped;
  rows.forEach((r, i) => {
    if (r.rev === 0) r.rev = i === rows.length - 1 ? 1 : rows.length + gap - i;
  });
  return { rows, rest, omitted, capped };
}

/**
 * The head a table says the PR was last at: its `(current)` row, else the highest Rev.
 */
export function previousHead(rows: readonly Row[]): string | null {
  const current = rows.find((r) => r.current);
  if (current) return current.sha;
  return rows.reduce((best: Row | null, r) => (!best || r.rev > best.rev ? r : best), null)?.sha ?? null;
}

/**
 * A revision's summary: head link, compare link, note. The compare text keeps `compare` before the
 * range. GitHub drops a link whose whole text is a range, and its row.
 */
function summaryLine(row: Row, repo: string) {
  const link = `<a href="https://github.com/${repo}/commit/${row.sha}"><code>${row.sha.slice(0, 7)}</code></a>`;
  const lead = row.current ? `<b>👉 ${link}</b> (current)` : link;
  const compare = row.prev
    ? ` · <a href="https://github.com/${repo}/compare/${row.prev}...${row.sha}">compare <code>${row.prev.slice(0, 7)}…${row.sha.slice(0, 7)}</code></a>`
    : '';
  const note = lineText(row.note);
  return `<summary>${lead}${compare}${note === '' ? '' : ` · ${note}`}</summary>`;
}

/**
 * A revision block: open if `current`; summary, table (author's rows or empty), typed lines,
 * `</details>`.
 */
function revisionBlock(row: Row, repo: string): string[] {
  const rows = row.rows.map((r) => twoCells(defusedRow(lineText(r)))).filter((r) => r !== '');
  const typed = row.typed.map((l) => defusedRow(lineText(l))).filter((l) => l !== '');
  // Set-width HTML tables scrolled sideways or read badly on phones. Blank lines keep Markdown
  // rendering in details (tried, 402px). An old head never goes in the head link, or force-pushing
  // back would pass the check.
  return [
    row.current ? '<details open>' : '<details>',
    summaryLine(row, repo),
    '',
    TABLE_HEAD,
    TABLE_RULE,
    ...(rows.length > 0 ? rows : [PLACEHOLDER]),
    '',
    ...(typed.length > 0 ? [...typed, ''] : []),
    '</details>',
  ];
}

/**
 * The block's content: heading (unless one precedes), a `<details>` per revision newest first, a
 * left-out note, and the kept lines.
 */
export function renderTable(
  { rows, rest, omitted, capped = 0 }: Table,
  repo: string,
  { heading }: { heading: boolean },
) {
  // One revision is current, the newest one that says so: the check reads the first, and one block is open.
  const newestCurrent = [...rows].sort((a, b) => b.rev - a.rev).find((r) => r.current);
  const sorted = [...rows]
    .sort((a, b) => b.rev - a.rev)
    .map((r) => (r.current && r !== newestCurrent ? { ...r, current: false } : r));
  return [
    ...(heading ? [HEADING, ''] : []),
    ...sorted.flatMap((r, i) => [...(i > 0 ? [''] : []), ...revisionBlock(r, repo)]),
    ...(omitted > 0
      ? ['', `_${omitted} earlier revision${omitted === 1 ? '' : 's'} left out to stay under GitHub's limit._`]
      : []),
    ...(capped > 0
      ? [
          '',
          `_${capped} earlier head${capped === 1 ? ' is' : 's are'} not listed: the table keeps the first head and the latest ones._`,
        ]
      : []),
    ...(rest.length > 0 ? ['', ...rest] : []),
  ].join('\n');
}

/**
 * What a summary says of the range between heads: compare link and note. `ahead` (plain push) has
 * no note, a rewrite says what it dropped, `gone` has no link.
 */
export function rangeNote({
  prev,
  how,
  dropped = 0,
}: {
  /** the old head */
  prev: string;
  /**
   * `ahead`: the PR grew; `rewritten`: a force-push or rebase; `gone`: the old head can't be read
   */
  how: 'ahead' | 'rewritten' | 'gone';
  /** commits the old head had that the branch no longer has */
  dropped?: number;
}): { prev: string | null; note: string } {
  const old = prev.slice(0, 7);
  if (how === 'ahead') return { prev, note: '' };
  if (how === 'gone') {
    return { prev: null, note: `rewritten, the old head <code>${old}</code> is gone` };
  }
  return {
    prev,
    note: `rewritten from <code>${old}</code>${dropped > 0 ? ` (${dropped} commit${dropped === 1 ? '' : 's'} dropped)` : ''}`,
  };
}

/**
 * Row 1's Why: the first line under `## Goal` or `## Problem`, cut at first stop and WHY_CHARS,
 * escaped. Empty when none.
 *
 * @param lines the description as `renderedLines` gives it
 */
export function goalSentence(lines: readonly string[]): string {
  const at = lines.findIndex((l) => /^#{2}\s+(Goal|Problem)\s*$/i.test(l.trim()));
  if (at === -1) return '';
  const text = lines.slice(at + 1).find((l) => l.trim() !== '' && !/^#{1,6}\s/.test(l.trim()));
  if (text === undefined) return '';
  const first = /^(.+?[.!?])\s/.exec(text.trim())?.[1] ?? text.trim();
  const cut = [...first].slice(0, WHY_CHARS).join('');
  return escape(cut);
}

/**
 * The table with a revision for `head` added as the only current one. An empty table gets revision
 * 1 for the opening head (`opened`), its row's Why the goal's first sentence.
 */
export function addRevision(
  table: Table,
  {
    head,
    prev,
    note,
    opened,
  }: {
    /** the new head, 40 hex */
    head: string;
    /** the head before it, which its compare link spans */
    prev: string | null;
    /** its note */
    note: string;
    /** the head the PR opened at, when the table has no revision */
    opened: { sha: string; why: string } | null;
  },
): Table {
  const rows = table.rows.map((r) => ({ ...r, current: false }));
  if (rows.length === 0 && opened) {
    rows.push({
      rev: 1,
      current: false,
      sha: opened.sha,
      prev: null,
      note: 'Opened',
      rows: opened.why === '' ? [] : [`| — | ${opened.why} |`],
      typed: [],
    });
  }
  const rev = rows.reduce((n, r) => Math.max(n, r.rev), 0) + 1;
  rows.push({ rev, current: true, sha: head, prev, note, rows: [], typed: [] });
  return { ...table, rows };
}

/**
 * The content held to REVISIONS_BUDGET by leaving out the oldest revisions whole. Revision 1 and
 * the newest always stay; a kept revision's rows are never touched.
 */
export function budgeted(table: Table, repo: string, options: { heading: boolean }): string {
  const text = (t: Table) => renderTable(t, repo, options);
  let list = table;
  const newest = Math.max(...list.rows.map((r) => r.rev));
  const middle = (r: Row) => r.rev !== 1 && r.rev !== newest;
  while (text(list).length > REVISIONS_BUDGET) {
    const droppable = list.rows.filter(middle);
    if (droppable.length === 0) break;
    const oldest = droppable.reduce((a, b) => (a.rev < b.rev ? a : b));
    list = {
      ...list,
      rows: list.rows.filter((r) => r !== oldest),
      omitted: list.omitted + 1,
    };
  }
  return text(list);
}
