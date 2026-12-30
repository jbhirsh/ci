// Reads JSONC as knip reads its config: comments and trailing commas are
// dropped, then JSON.parse runs. No dependency, as CLAUDE.md "Runtime
// dependencies" says. Invalid input throws JSON.parse's SyntaxError.

import { must } from '../lib/must.ts';

export function parseJsonc(text: string): unknown {
  let out = '';
  // A byte-order mark, as some editors write, isn't JSON's.
  let i = text.startsWith('\uFEFF') ? 1 : 0;
  while (i < text.length) {
    const c = text[i];
    if (c === '"') {
      const end = stringEnd(text, i);
      out += text.slice(i, end);
      i = end;
    } else if (c === '/' && text[i + 1] === '/') {
      while (i < text.length && text[i] !== '\n') i++;
    } else if (c === '/' && text[i + 1] === '*') {
      const end = text.indexOf('*/', i + 2);
      if (end === -1) throw new SyntaxError('Unterminated comment in JSONC');
      out += ' ';
      i = end + 2;
    } else {
      out += c;
      i++;
    }
  }
  return JSON.parse(withoutTrailingCommas(out));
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
