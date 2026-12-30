// The slow-test comments of a test file (ci#483): a unit test over 100 ms passes only with one.
//
//     // slow-test: lays out every row of a full report, as the whole table is what's tested
//     it('renders the full report', …)
//
// The comment sits above its `it` or `test` call, `.each` included, and may run on over more
// comment lines. Read as text, so the description check needs no install. A test is named by its
// own title. A comment whose title can't be read is listed under the line below it, so none goes
// unapproved.

import { must } from '../lib/must.ts';

export type Exception = { name: string; reason: string };

const MARK = /^\s*\/\/\s*slow-test:(.*)$/;
const COMMENT = /^\s*\/\/\s?(.*)$/;
const CALL = /^\s*(?:it|test)\b((?:\s*\.\w+)*)\s*/;
/** Modifiers whose own call comes before the one holding the title. */
const CURRIED = /\.(?:each|for|skipIf|runIf|prop)\b/;
const TITLE = /^\s*(['"`])((?:\\.|(?!\1)[^\\])*)\1/;
/** A string, a template, a comment or a regex literal, so brackets inside them aren't counted. */
const QUOTED =
  /'(?:\\.|[^'\\\n])*'|"(?:\\.|[^"\\\n])*"|`(?:\\.|[^`\\])*`|\/\/[^\n]*|\/\*[\s\S]*?\*\/|([([,=:]\s*)\/(?:\\.|\[(?:\\.|[^\]\\\n])*\]|[^/\\\n*[])(?:\\.|\[(?:\\.|[^\]\\\n])*\]|[^/\\\n[])*\//g;

/** Whether a file holds integration tests, which may start a program (judge.ts). */
export function isIntegrationFile(file: string) {
  return /\.integration\.test\.[cm]?[jt]sx?$/.test(file);
}

/** Whether a file's tests are held to the time limits. */
export function isTestFile(file: string) {
  return /(?:\.test\.[cm]?[jt]sx?|(?:^|\/)__tests__\/.*\.[cm]?[jt]sx?)$/.test(file);
}

/** `text` after the bracketed group or template it opens with, or null. */
function afterFirstGroup(text: string): string | null {
  // The bracket or `=` a regex literal follows is matched with it, and kept.
  const flat = text.replace(
    QUOTED,
    (quoted, lead: string | undefined) => (lead ?? '') + quoted.slice(lead?.length ?? 0).replace(/[^\n]/g, '_'),
  );
  if (flat.startsWith('_')) return text.slice(text.indexOf('`', 1) + 1);
  if (!flat.startsWith('(')) return null;
  let depth = 0;
  for (const [i, char] of flat.split('').entries()) {
    if (char === '(') depth++;
    else if (char === ')' && --depth === 0) return text.slice(i + 1);
  }
  return null;
}

/** `text` without the type arguments it opens with: `it.each<[string, Map<a, b>]>(…)`. */
function afterTypes(text: string): string {
  if (!text.startsWith('<')) return text;
  let depth = 0;
  for (const [i, char] of text.split('').entries()) {
    if (char === '<') depth++;
    // an arrow's `>` closes nothing
    else if (char === '>' && text[i - 1] !== '=' && --depth === 0) return text.slice(i + 1).trimStart();
  }
  return text;
}

/** The title of the test call that `code` starts with, if readable, and how far down it opens. */
function titleOf(code: string): { name: string | undefined; down: number } | null {
  const call = CALL.exec(code);
  if (!call) return null;
  let rest: string | null = afterTypes(code.slice(call[0].length));
  if (CURRIED.test(must(call[1]))) rest = afterFirstGroup(rest);
  const opened = /^\s*\(/.exec(rest ?? '');
  if (!opened) return null;
  const after = (rest as string).slice(opened[0].length);
  const before = code.slice(0, code.length - after.length);
  return { name: TITLE.exec(after)?.[2], down: before.split('\n').length - 1 };
}

/**
 * A comment, with its test's line and title. The line is the one opening the titled call, from 1.
 * `refused` says why a comment can cover no test.
 */
export type Mark = Exception & { line: number; title: string | null; refused: string | null };

/** Why the code under a comment can't be excused, or null. */
function refusal(code: string): string | null {
  if (/^\s*describe\b/.test(code)) return 'it covers one test, not a describe';
  const call = CALL.exec(code);
  if (!call) return 'it goes right above an it or test call';
  // Vitest gives a tagged table's tests the wrong line.
  const table = CURRIED.test(must(call[1])) && afterTypes(code.slice(call[0].length)).startsWith('`');
  return table ? 'give .each an array, not a template, under it' : null;
}

/** Each slow-test comment in `source`, in order. */
export function marksIn(source: string): Mark[] {
  const lines = source.split(/\r?\n/);
  const found: Mark[] = [];
  for (const [i, text] of lines.entries()) {
    const mark = MARK.exec(text);
    if (!mark) continue;
    const reason = [must(mark[1])];
    let next = i + 1;
    // past the last line there is no comment to read
    for (; COMMENT.test(lines[next] ?? ''); next++) reason.push(must(lines[next]).replace(COMMENT, '$1'));
    const code = lines.slice(next).join('\n');
    const titled = titleOf(code);
    const name = titled?.name ?? must(code.trim().split('\n')[0]);
    const why = reason.join(' ').replace(/\s+/g, ' ').trim();
    if (name === '' || why === '') continue;
    const line = next + 1 + (titled?.down ?? 0);
    found.push({ name, reason: why, line, title: titled?.name ?? null, refused: refusal(code) });
  }
  return found;
}

/** Each excused test in `source`, in order. */
export function exceptionsIn(source: string): Exception[] {
  return marksIn(source).map(({ name, reason }) => ({ name, reason }));
}

/**
 * The exceptions of `head` that `base` doesn't have. A test moved or a file renamed asks nothing
 * again; a second test excused with the same words does.
 */
export function added(base: readonly Exception[], head: readonly Exception[]): Exception[] {
  const key = (e: Exception) => JSON.stringify([e.name, e.reason]);
  const had = new Map<string, number>();
  for (const e of base) had.set(key(e), (had.get(key(e)) ?? 0) + 1);
  return head.filter((e) => {
    const left = had.get(key(e)) ?? 0;
    had.set(key(e), left - 1);
    return left <= 0;
  });
}
