/**
 * What a file does, with its comments and layout taken out, so that two versions can be compared.
 * A check that costs time or money skips a change that only rewrites comments (ci#417).
 *
 * `codeOf` returns null for a file it can't read for sure: another language, or a syntax error.
 * A null always counts as a change of code. Comments that steer a tool (`eslint-disable`,
 * `@ts-expect-error`, `v8 ignore`, …) are kept, in their place.
 *
 *   - TypeScript and JavaScript: the syntax tree's tokens, read by the TypeScript passed in.
 *   - YAML: its lines, less whole-line comments. Inside a block, only a `run: |` script loses them,
 *     and keeps them all when a heredoc or a quote that spans lines could make a `#` line data.
 *   - CSS: its text, less comments and extra spaces.
 */
import type ts from 'typescript';

type TS = typeof ts;

/** A comment's line that a tool reads. */
const DIRECTIVE =
  /^(?:eslint|@jest-environment|@ts-|prettier-|stryker|v8 ignore|c8 |istanbul |knip|jscpd|nosemgrep|codeql|@vitest-environment|@jsx|@vite-ignore|vite-ignore|[#@]__|webpack|sourceMappingURL|<reference|@license|@preserve|@public\b|@internal\b|type-coverage|depcruise|dependency-cruiser|noinspection|stylelint|actionlint|zizmor|yaml-language-server)/i;

/** The lines of a comment that a tool reads, without the comment's marks or an ESLint reason. */
export function directives(comment: string): string[] {
  return comment
    .split('\n')
    .map((line) =>
      line
        .replace(/^\s*(?:\/\/\/?|\/\*+|\*+(?!\/)|#)?\s*/, '')
        .replace(/\s*\*+\/\s*$/, '')
        .trim(),
    )
    .filter((line) => DIRECTIVE.test(line))
    .map((line) => (line.startsWith('eslint') ? line.replace(/\s+--\s.*$/, '') : line));
}

const SCRIPT = /\.(?:[cm]?[jt]s|[jt]sx)(?:\.tmpl)?$/;

/** The tokens of a TypeScript or JavaScript file, or null when it doesn't parse. */
function codeOfScript(api: TS, file: string, text: string): string | null {
  const jsx = /x(?:\.tmpl)?$/.test(file);
  const source = api.createSourceFile(file, text, api.ScriptTarget.Latest, true, jsx ? api.ScriptKind.TSX : undefined);
  const { parseDiagnostics } = source as unknown as { parseDiagnostics: unknown[] };
  if (parseDiagnostics.length) return null;
  const out: { at: number; code: string }[] = [];
  const comments = new Map<number, ts.CommentRange>();
  const visit = (node: ts.Node) => {
    if (node.kind >= api.SyntaxKind.FirstJSDocNode && node.kind <= api.SyntaxKind.LastJSDocNode) return;
    if (node.kind !== api.SyntaxKind.JsxText) {
      for (const range of [
        ...(api.getLeadingCommentRanges(text, node.pos) ?? []),
        ...(api.getTrailingCommentRanges(text, node.pos) ?? []),
        ...(api.getTrailingCommentRanges(text, node.end) ?? []),
      ]) {
        comments.set(range.pos, range);
      }
    }
    // `{/* a note */}` renders nothing, and nor does the line break around it.
    if (api.isJsxExpression(node) && !node.expression) {
      node.getChildren(source).forEach(visit);
      return;
    }
    if (api.isJsxText(node)) {
      if (!node.containsOnlyTriviaWhiteSpaces) out.push({ at: node.pos, code: text.slice(node.pos, node.end) });
      return;
    }
    const children = node.getChildren(source);
    const inEmpty = node.parent && api.isJsxExpression(node.parent) && !node.parent.expression;
    if (children.length > 0) {
      out.push({ at: node.getStart(source), code: `(${node.kind}` });
      children.forEach(visit);
      out.push({ at: node.end, code: ')' });
    } else if (!inEmpty && node.kind !== api.SyntaxKind.SyntaxList) {
      out.push({ at: node.getStart(source), code: `${node.kind}:${node.getText(source)}` });
    }
  };
  visit(source);
  const notes = [...comments.values()]
    .sort((a, b) => a.pos - b.pos)
    .flatMap((range) => directives(text.slice(range.pos, range.end)).map((code) => ({ at: range.pos, code })));
  const merged: string[] = [];
  let next = 0;
  for (const token of out) {
    while (next < notes.length && notes[next].at < token.at) merged.push(`# ${notes[next++].code}`);
    merged.push(token.code);
  }
  merged.push(...notes.slice(next).map((note) => `# ${note.code}`));
  const hashbang = /^#!.*/.exec(text)?.[0] ?? '';
  return JSON.stringify([hashbang, merged]);
}

/** A block scalar's opening: `key: |`, `- >-`, `key: &name |` and the like. */
const BLOCK = /(?:^\s*|:\s+|-\s+)(?:[&!]\S*\s+)*[|>][-+]?\d?[-+]?\s*(?:#.*)?$/;

/** A quoted value that its line does not close: the lines after it are part of the string. */
const OPEN_QUOTE = /^\s*(?:- +)*(?:[^\s:#]+:\s+)?(?:"(?:\\.|[^"\\])*|'(?:''|[^'])*)$/;

const indentOf = (line: string) => line.length - line.trimStart().length;

/** Whether a script's block, after line `at`, may hold a `#` line that is data. */
function holdsData(lines: string[], at: number, column: number): boolean {
  for (const line of lines.slice(at + 1)) {
    if (line.trim() !== '' && indentOf(line) <= column) return false;
    if (/^\s*#/.test(line)) continue;
    // A heredoc, or a quote left open at the end of its line.
    if (/<<-?\s*\\?["']?[A-Za-z_]/.test(line)) return true;
    const bare = line.replace(/\\./g, '').replace(/"[^"]*"|'[^']*'/g, '');
    if (/["']/.test(bare)) return true;
  }
  return false;
}

/** A YAML file's lines, less the ones that are only a comment, or null when that can't be told. */
function codeOfYaml(text: string): string | null {
  const lines = text.split('\n');
  const kept: string[] = [];
  let block: { column: number; script: boolean } | null = null;
  for (const [at, line] of lines.entries()) {
    const indent = indentOf(line);
    const comment = /^\s*#(?!!)/.test(line);
    if (block && (line.trim() === '' || indent > block.column)) {
      const removable = block.script && comment && !kept[kept.length - 1].endsWith('\\');
      if (!removable || directives(line.trim()).length > 0) kept.push(line);
      continue;
    }
    block = null;
    if (comment) {
      kept.push(...directives(line.trim()).map((code) => `# ${code}`));
      continue;
    }
    if (OPEN_QUOTE.test(line)) return null;
    // Blank lines stay: in a value of several lines, one is a line break.
    kept.push(line.trimEnd());
    if (BLOCK.test(line)) {
      // A key after list dashes starts where it stands; a bare `- |` is as deep as its dash.
      const column = /^\s*(?:- +)+(?=[^\s|>&!])/.exec(line)?.[0].length ?? indent;
      const literal = /^\s*(?:- +)?run:\s+\|/.test(line);
      block = { column, script: literal && !holdsData(lines, at, column) };
    }
  }
  return kept.join('\n').trimEnd();
}

/**
 * A CSS file's text with its comments out and each run of space as one space. A comment with no
 * space beside it can join two words or part them, so it stays as a mark unless punctuation is
 * next to it. Strings are untouched.
 */
function codeOfCss(text: string): string {
  const notes: string[] = [];
  const code = text.replace(
    /("(?:\\[\s\S]|[^"\\\n])*"|'(?:\\[\s\S]|[^'\\\n])*')|((?:\s|\/\*[\s\S]*?\*\/)+)/g,
    (match, quoted: string | undefined, gap: string | undefined, at: number) => {
      if (quoted !== undefined) return quoted;
      for (const comment of match.match(/\/\*[\s\S]*?\*\//g) ?? []) notes.push(...directives(comment));
      if (/\s/.test(match.replace(/\/\*[\s\S]*?\*\//g, ''))) return ' ';
      const [before, after] = [text[at - 1] ?? '{', text[at + match.length] ?? '}'];
      return /[{};,]/.test(before) || /[{};,]/.test(after) ? '' : '\u0001';
    },
  );
  return JSON.stringify([code.trim(), notes]);
}

/** Whether `codeOf` needs TypeScript to read this file. */
export const needsTypeScript = (file: string) => SCRIPT.test(file);

/** Whether `codeOf` reads this kind of file. */
export const readable = (file: string) => SCRIPT.test(file) || /\.(?:ya?ml|css)$/.test(file);

/** What the file does, as text to compare, or null when that can't be said. */
export function codeOf(api: TS | null, file: string, text: string): string | null {
  if (SCRIPT.test(file)) return api ? codeOfScript(api, file, text) : null;
  if (/\.ya?ml$/.test(file)) return codeOfYaml(text);
  if (file.endsWith('.css')) return codeOfCss(text);
  return null;
}

/** Whether two versions of a file differ only in comments and layout. */
export function commentOnly(api: TS | null, file: string, before: string, after: string): boolean {
  if (before === after) return true;
  const was = codeOf(api, file, before);
  return was !== null && was === codeOf(api, file, after);
}
