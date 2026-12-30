/**
 * A file's code without comments or layout, so paid checks skip comment-only changes (ci#417). `codeOf` returns
 * null when unsure (other language, syntax error): that counts as a change. Tool-steering comments are kept.
 *
 * TypeScript uses tokens; YAML keeps lines; CSS text.
 */
import type ts from 'typescript';
import { must } from '../lib/must.ts';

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
        .replace(/^\s*(?:\/\/\/?|\/\*+|\*+(?!\/)|#)\s*/, '')
        .replace(/(?<!\s)\s*(?<!\*)\*+\/\s*$/, '')
        .trim(),
    )
    .filter((line) => DIRECTIVE.test(line))
    .map((line) => (line.startsWith('eslint') ? line.replace(/(?<!\s)\s+--\s.*/, '') : line));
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
    // The source file has no parent, whatever the types say.
    const parent = node.parent as typeof node.parent | undefined;
    const inEmpty = parent && api.isJsxExpression(parent) && !parent.expression;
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
  // The end of the file is a token, past every comment.
  const merged: string[] = [];
  let next = 0;
  for (const token of out) {
    while (next < notes.length && must(notes[next]).at < token.at) merged.push(`# ${must(notes[next++]).code}`);
    merged.push(token.code);
  }
  const hashbang = /^#!.*/.exec(text)?.[0] ?? '';
  return JSON.stringify([hashbang, merged]);
}

/** A block scalar's opening: `key: |`, `- >-`, `key: &name |` and the like. */
const BLOCK = /(?:^\s*|:\s+|-\s+)(?:[&!]\S*\s+)*[|>][-+]?\d?[-+]?\s*(?:#.*)?$/;

/** One quoted string, from its opening quote to its closing one. */
const QUOTED = /"(?:\\.|[^"\\])*"|'(?:''|[^'])*'(?!')/y;

/**
 * How deep in flow brackets a line ends, or null when it opens a quoted value it doesn't close. A quote opens one
 * only where a value can start, so an apostrophe in plain words doesn't.
 */
function flowDepthAfter(line: string, depth: number): number | null {
  const flow = { depth, start: true, keyed: false };
  for (let i = 0; i < line.length; i += 1) {
    const c = must(line[i]);
    if (flow.start && (c === '"' || c === "'")) {
      QUOTED.lastIndex = i;
      if (!QUOTED.test(line)) return null;
      i = QUOTED.lastIndex - 1;
      flow.start = false;
    } else if (c === '#' && /\s/.test(line[i - 1] ?? ' ')) {
      break;
    } else if (flow.start && (c === '&' || c === '!')) {
      while (!/\s/.test(line[i + 1] ?? ' ')) i += 1;
    } else {
      take(flow, c, /\s/.test(line[i + 1] ?? ' '));
    }
  }
  return flow.depth;
}

/** Where a YAML line has got to: its bracket depth, and whether a value or a key may come next. */
type Flow = { depth: number; start: boolean; keyed: boolean };

/** Moves `flow` past a character that opens no quote, comment or tag. */
function take(flow: Flow, c: string, spaceNext: boolean) {
  if ((c === '[' || c === '{') && flow.start) {
    flow.depth += 1;
  } else if (c === ',' && flow.depth > 0) {
    flow.start = true;
  } else if ((c === ']' || c === '}') && flow.depth > 0) {
    flow.depth -= 1;
    flow.start = false;
    flow.keyed = false;
  } else if (c === ':' && (flow.depth > 0 || (spaceNext && !flow.keyed))) {
    flow.start = true;
    flow.keyed = true;
  } else if (!/\s/.test(c)) {
    flow.start = flow.start && (c === '-' || c === '?') && spaceNext;
  }
}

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

// YAML drops whole-line comments. Inside a block, only a `run: |` script loses them, unless a heredoc or
// multiline quote could make `#` data.

/** A YAML file's lines, less the ones that are only a comment, or null when that can't be told. */
function codeOfYaml(text: string): string | null {
  const lines = text.split('\n');
  const kept: string[] = [];
  let block: { column: number; script: boolean } | null = null;
  let depth = 0;
  for (const [at, line] of lines.entries()) {
    const indent = indentOf(line);
    const comment = /^\s*#(?!!)/.test(line);
    if (block && (line.trim() === '' || indent > block.column)) {
      const removable = block.script && comment && !must(kept[kept.length - 1]).endsWith('\\');
      if (!removable || directives(line).length > 0) kept.push(line);
      continue;
    }
    block = null;
    if (comment) {
      kept.push(...directives(line).map((code) => `# ${code}`));
      continue;
    }
    const after = flowDepthAfter(line, depth);
    if (after === null) return null;
    depth = after;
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
 * CSS without comments, spaces collapsed. A comment with no space beside it can join or split words. So it stays
 * as a mark unless punctuation is next. Strings are untouched.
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
