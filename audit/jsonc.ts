// Reads JSONC as knip reads its config: comments and trailing commas are
// dropped, then JSON.parse runs. No dependency, as CLAUDE.md "Runtime
// dependencies" says. Invalid input throws JSON.parse's SyntaxError.

import { must } from '../lib/must.ts';

export function parseJsonc(text: string): unknown {
  let out = '';
  // A byte-order mark, as some editors write, isn't JSON's.
  let i = text.startsWith('\uFEFF') ? 1 : 0;
  while (i < text.length) {
    const piece = pieceAt(text, i);
    out += piece.keep;
    i = piece.end;
  }
  return JSON.parse(withoutTrailingCommas(out));
}

/** What the text keeps of the piece at `i`, and where the next one starts. */
function pieceAt(text: string, i: number): { keep: string; end: number } {
  const two = text.slice(i, i + 2);
  if (two === '//') {
    const newline = text.indexOf('\n', i);
    return { keep: '', end: newline === -1 ? text.length : newline };
  }
  if (two === '/*') {
    const close = text.indexOf('*/', i + 2);
    if (close === -1) throw new SyntaxError('Unterminated comment in JSONC');
    return { keep: ' ', end: close + 2 };
  }
  const end = two.startsWith('"') ? stringEnd(text, i) : i + 1;
  return { keep: text.slice(i, end), end };
}

/** The index just past the string that opens at `start`, or past the end of an unclosed one. */
function stringEnd(text: string, start: number) {
  let i = start + 1;
  while (i < text.length && text[i] !== '"') i += text[i] === '\\' ? 2 : 1;
  return i + 1;
}

/**
 * Drops each comma that only whitespace separates from a closing `]` or
 * `}`, outside strings.
 *
 * @param text comment-free JSON
 */
function withoutTrailingCommas(text: string) {
  let out = '';
  let i = 0;
  while (i < text.length) {
    const c = text[i];
    if (c === '"') {
      const end = stringEnd(text, i);
      out += text.slice(i, end);
      i = end;
      continue;
    }
    if (c === ',') {
      let j = i + 1;
      while (j < text.length && /\s/.test(must(text[j]))) j++;
      if (text[j] === ']' || text[j] === '}') {
        i++;
        continue;
      }
    }
    out += c;
    i++;
  }
  return out;
}
