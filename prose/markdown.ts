/**
 * Reads the prose out of GitHub Markdown, one string for each paragraph, list item and table cell.
 *
 * Left out, as none of it is a sentence someone writes here: front matter, fenced, indented and
 * `<pre>` code, comments, the blocks our tools write between a marker pair (`<!-- pr-gif:x -->…<!-- /pr-gif:x -->`),
 * headings, summaries, block quotes and link addresses. A code span, a bare address and a
 * `{{placeholder}}` each count as one word.
 */
import { findings, masked, type Finding } from './rules.ts';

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
    if (open && !(open[1].includes('`') && open[2].includes('`'))) {
      fence = open[1];
      kept.push('');
    } else if (fence !== null) {
      if (mark && mark[1].includes(fence) && mark[2].trim() === '') fence = null;
    } else {
      kept.push(line);
    }
  }
  return (
    kept
      .join('\n')
      // Whichever opens first wins: a backtick in a comment opens no code, nor code a comment.
      .replace(
        /<!--[\s\S]*?(?:-->|$)|<code[^>]*>[\s\S]*?<\/code>|(?<!`)(`+)(?!`)(?:(?!\n\s*\n)[\s\S])*?[^`]\1(?!`)/gi,
        (all) => (all.startsWith('<!--') ? all : masked(all.replace(/\s+/g, ' '))),
      )
      .replace(/<!--\s*([\w-]+(?::[^\s<>]+)?)[^>]*-->[\s\S]*?<!--\s*\/\1\s*-->/g, '\n\n')
      .replace(/<!--[\s\S]*?(?:-->|$)/g, '\n\n')
      .replace(/<(summary|pre|blockquote)\b[^>]*>[\s\S]*?<\/\1>/gi, '\n\n')
  );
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

/** The Markdown's paragraphs, list items and table cells, as plain text. */
export function paragraphsOf(markdown: string): string[] {
  const out: string[] = [];
  let current = '';
  // Four spaces after a blank line are code, unless they indent a list item's next paragraph.
  let blank = true;
  let inList = false;
  const end = () => {
    for (const part of current.split(BREAK)) out.push(plain(part));
    current = '';
  };
  for (const raw of withoutBlocks(markdown).split('\n')) {
    const line = raw.trim();
    const code: boolean = blank && !inList && /^(?: {4}|\t)/.test(raw);
    if (blank && line !== '' && !/^\s/.test(raw)) inList = false;
    blank = line === '' || code;
    if (code) continue;
    if (line === '' || /^(?:#{1,6}(?:\s|$)|[-*_=\s]{3,}$|>)/.test(line)) {
      end();
    } else if (line.startsWith('|')) {
      end();
      for (const cell of line.split(/(?<!\\)\|/)) {
        current = cell;
        end();
      }
    } else {
      const item = /^(?:[-*+]|\d+[.)])\s+(?:\[[ xX]\]\s)?(.*)/.exec(line);
      if (item) {
        end();
        inList = true;
      }
      // An item can hold a quote and nothing else.
      if (!item?.[1].startsWith('>')) current += ` ${item ? item[1] : line}`;
    }
  }
  end();
  return out.filter((p) => /[\p{L}\p{N}]/u.test(p));
}

/**
 * What is wrong with a Markdown text's writing. With `before`, the text it replaces, only what the
 * edit adds or changes is judged.
 */
export function markdownFindings(markdown: string, before = ''): Finding[] {
  const old = new Set(findings(paragraphsOf(before), { doc: true }).map((f) => f.text));
  return findings(paragraphsOf(markdown), { doc: true }).filter((f) => !old.has(f.text));
}
