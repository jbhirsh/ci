/**
 * Reads GitHub Markdown's prose, a string per paragraph, list item and cell. Code, comments, tool
 * marker blocks, headings, summaries, quotes and link addresses are left out. Code spans, bare
 * addresses and `{{placeholders}}` count as one word.
 */
import { findings, masked, type Finding } from './rules.ts';
import { must } from '../lib/must.ts';

/** Whole blocks that are no prose, taken out before the lines are read. */
function withoutBlocks(markdown: string): string {
  const lines = markdown
    .replace(/\r\n/g, '\n')
    .replace(/^---\n[\s\S]*?\n---(?=\n|$)/, '')
    .split('\n');
  const kept: string[] = [];
  let fence: string | null = null;
  for (const line of lines) {
    const mark = /^[\s>]*(`{3,}|~{3,})(.*)/.exec(line);
    // A fence can open on a list item's own line, after its marker.
    const open: RegExpExecArray | false | null =
      fence === null && /^[\s>]*(?:(?:[-*+]|\d+[.)])\s+)*(`{3,}|~{3,})(.*)/.exec(line);
    if (open && !(must(open[1]).includes('`') && must(open[2]).includes('`'))) {
      fence = must(open[1]);
      kept.push('');
    } else if (fence !== null) {
      if (mark && must(mark[1]).includes(fence) && must(mark[2]).trim() === '') fence = null;
    } else {
      kept.push(line);
    }
  }
  const masks = kept
    .join('\n')
    // Whichever opens first wins: a backtick in a comment opens no code, nor code a comment.
    .replace(
      /<!--[\s\S]*?(?:-->|$)|<code[^>]*>[\s\S]*?<\/code>|(?<!`)(`+)(?!`)(?:(?!\n\s*\n)[\s\S])*?[^`]\1(?!`)/gi,
      (all) => (all.startsWith('<!--') ? all : masked(all.replace(/\s+/g, ' '))),
    );
  return withoutTools(masks)
    .replace(/<!--[\s\S]*?(?:-->|$)/g, '\n\n')
    .replace(/<(summary|pre|blockquote)\b[^>]*>[\s\S]*?<\/\1>/gi, '\n\n');
}

/**
 * `text` without each block a marker opens and its closing marker ends: a tool's writing, not
 * prose. `<!-- name:key -->` is closed by `<!-- /name:key -->` or `<!-- /name -->`.
 */
function withoutTools(text: string): string {
  let out = '';
  let from = 0;
  for (let at = text.indexOf('<!--'); at !== -1; at = text.indexOf('<!--', Math.max(from, at + 1))) {
    const shut = text.indexOf('>', at + 4);
    const marker = shut >= at + 6 && text.slice(shut - 2, shut) === '--' ? text.slice(at + 4, shut - 2) : '';
    const name = /^\s*([\w-]+(?::[^\s<>]+)?)/.exec(marker)?.[1];
    if (name === undefined) continue;
    const end = closedAt(text, name, shut + 1);
    if (end === -1) continue;
    out += `${text.slice(from, at)}\n\n`;
    from = end;
  }
  return out + text.slice(from);
}

/** Where the first closing marker of `name` after `start` ends, or -1. */
function closedAt(text: string, name: string, start: number): number {
  for (const closer of [name, must(name.split(':')[0])]) {
    const close = new RegExp(`<!--\\s*\\/${closer.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*-->`, 'g');
    close.lastIndex = start;
    if (close.exec(text)) return close.lastIndex;
  }
  return -1;
}

/** A paragraph's own words: links by their text, no images, tags or emphasis marks. */
function plain(text: string): string {
  return text
    .replace(/!\[[^\][]*\]\([^)]*\)/g, '')
    .replace(/\[([^\][]*)\](?:\((?:[^()]|\([^()]*\))*\)|\[[^\]]*\])/g, '$1')
    .replace(/<?https?:\/\/[^\s)>]+>?/g, masked)
    .replace(/\{\{[^{}]*\}\}/g, masked)
    .replace(/<\/?[a-z][^>]*>/gi, ' ')
    .replace(/\*|(?<![\p{L}\p{N}])_|_(?![\p{L}\p{N}])/gu, '')
    .replace(/\s+/g, ' ')
    .trim();
}

/** What ends a paragraph inside a line: a line break, as on the page, or a block's own tag. */
const BREAK = /<br\s*\/?>|<\/?(?:li|p|td|th|tr|div|h[1-6]|ul|ol|table|details)\b[^>]*>/i;

/** The paragraphs being gathered, and where in the Markdown the reader is. */
type Gathering = { out: string[]; current: string; blank: boolean; inList: boolean };

function end(at: Gathering) {
  for (const part of at.current.split(BREAK)) at.out.push(plain(part));
  at.current = '';
}

/** Whether this line is indented code, which also moves `at` past it. */
function isCode(at: Gathering, raw: string, line: string): boolean {
  // Four spaces after a blank line are code, unless they indent a list item's next paragraph.
  const code = at.blank && !at.inList && /^(?: {4}|\t)/.test(raw);
  if (at.blank && line !== '' && !/^\s/.test(raw)) at.inList = false;
  at.blank = line === '' || code;
  return code;
}

/** A table row: each cell is a paragraph of its own. */
function takeRow(at: Gathering, line: string) {
  end(at);
  for (const cell of line.split(/(?<!\\)\|/)) {
    at.current = cell;
    end(at);
  }
}

/** A line of a paragraph, or the first of a list item. */
function takeText(at: Gathering, line: string) {
  const item = /^(?:[-*+]|\d+[.)])\s+(?:\[[ xX]\]\s)?(.*)/.exec(line);
  if (item) {
    end(at);
    at.inList = true;
  }
  // An item can hold a quote and nothing else.
  if (!item?.[1]?.startsWith('>')) at.current += ` ${item ? item[1] : line}`;
}

/** The Markdown's paragraphs, list items and table cells, as plain text. */
export function paragraphsOf(markdown: string): string[] {
  const at: Gathering = { out: [], current: '', blank: true, inList: false };
  for (const raw of withoutBlocks(markdown).split('\n')) {
    const line = raw.trim();
    if (isCode(at, raw, line)) continue;
    if (line === '' || /^(?:#{1,6}(?:\s|$)|[-*_=\s]{3,}$|>)/.test(line)) end(at);
    else if (line.startsWith('|')) takeRow(at, line);
    else takeText(at, line);
  }
  end(at);
  return at.out.filter((p) => /[\p{L}\p{N}]/u.test(p));
}

/**
 * What is wrong with a Markdown text's writing. With `before`, the text it replaces, only what the
 * edit adds or changes is judged.
 */
export function markdownFindings(markdown: string, before = ''): Finding[] {
  const old = new Set(findings(paragraphsOf(before), { doc: true }).map((f) => f.text));
  return findings(paragraphsOf(markdown), { doc: true }).filter((f) => !old.has(f.text));
}
