// The slow-test comments of a test file (ci#483): a test over 100 ms passes only with one.
//
//     // slow-test: starts a real git repository, as the log format is what's tested
//     it('reads the commits', …)
//
// The comment sits above its `it` or `test` call, `.each` included, and may run on over more
// comment lines. Read as text, so the description check needs no install. A test is named by its
// own title. A comment whose title can't be read is listed under the line below it, so none goes
// unapproved.

export type Exception = { name: string; reason: string };

const MARK = /^\s*\/\/\s*slow-test:\s*(.*)$/;
const COMMENT = /^\s*\/\/\s?(.*)$/;
const CALL = /^\s*(?:it|test)\b((?:\s*\.\w+)*)\s*/;
/** Modifiers whose own call comes before the one holding the title. */
const CURRIED = /\.(?:each|for|skipIf|runIf|prop)\b/;
const TITLE = /^\s*(['"`])((?:\\.|(?!\1)[^\\])*)\1/;
/** A string, a template or a comment, so brackets inside them aren't counted. */
const QUOTED = /'(?:\\.|[^'\\\n])*'|"(?:\\.|[^"\\\n])*"|`(?:\\.|[^`\\])*`|\/\/[^\n]*|\/\*[\s\S]*?\*\//g;

/** Whether a file's tests are held to the time limits. */
export function isTestFile(file: string) {
  return /(?:\.test\.[cm]?[jt]sx?|(?:^|\/)__tests__\/.*\.[cm]?[jt]sx?)$/.test(file);
}

/** `text` after the bracketed group or template it opens with, or null. */
function afterFirstGroup(text: string): string | null {
  const flat = text.replace(QUOTED, (quoted) => quoted.replace(/[^\n]/g, '_'));
  if (flat.startsWith('_')) return text.slice(text.indexOf('`', 1) + 1);
  if (!flat.startsWith('(')) return null;
  let depth = 0;
  for (let i = 0; i < flat.length; i++) {
    if (flat[i] === '(') depth++;
    else if (flat[i] === ')' && --depth === 0) return text.slice(i + 1);
  }
  return null;
}

/** `text` without the type arguments it opens with: `it.each<[string, Map<a, b>]>(…)`. */
function afterTypes(text: string): string {
  if (!text.startsWith('<')) return text;
  let depth = 0;
  for (let i = 0; i < text.length; i++) {
    if (text[i] === '<') depth++;
    // an arrow's `>` closes nothing
    else if (text[i] === '>' && text[i - 1] !== '=' && --depth === 0) return text.slice(i + 1).trimStart();
  }
  return text;
}

/** The title of the test call that `code` starts with, and how many lines down it opens. */
function titleOf(code: string): { name: string; down: number } | null {
  const call = CALL.exec(code);
  if (!call) return null;
  let rest: string | null = afterTypes(code.slice(call[0].length));
  if (CURRIED.test(call[1])) rest = afterFirstGroup(rest);
  const opened = rest === null ? null : /^\s*\(/.exec(rest);
  if (!opened) return null;
  const name = TITLE.exec((rest as string).slice(opened[0].length))?.[2];
  if (name === undefined) return null;
  const before = code.slice(0, code.length - (rest as string).length + opened[0].length);
  return { name, down: before.split('\n').length - 1 };
}

/**
 * A comment, with the line Vitest gives its test. That is the line opening the titled call,
 * counted from 1. `describe` says the comment sits on a `describe`, which none may excuse.
 */
export type Mark = Exception & { line: number; describe: boolean };

/** Each slow-test comment in `source`, in order. */
export function marksIn(source: string): Mark[] {
  const lines = source.split(/\r?\n/);
  const found: Mark[] = [];
  for (let i = 0; i < lines.length; i++) {
    const mark = MARK.exec(lines[i]);
    if (!mark) continue;
    const reason = [mark[1]];
    let next = i + 1;
    for (; next < lines.length; next++) {
      const more = COMMENT.exec(lines[next]);
      if (!more) break;
      reason.push(more[1]);
    }
    const code = lines.slice(next).join('\n');
    const title = titleOf(code);
    const name = title?.name ?? code.trim().split('\n')[0];
    const why = reason.join(' ').replace(/\s+/g, ' ').trim();
    if (name === '' || why === '') continue;
    const line = next + 1 + (title?.down ?? 0);
    found.push({ name, reason: why, line, describe: /^\s*describe\b/.test(code) });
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
