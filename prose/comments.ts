/**
 * Holds code comments to the writing limits and a length cap (ci#417):
 *
 *   node prose/comments.ts [file or folder …]
 *
 * A header may have 80 words, any other comment 40, plus the docs' limits (`rules.ts`). Code isn't
 * counted. TypeScript and JavaScript are read by syntax tree, others by line. Trailing YAML and shell
 * comments aren't read. Apps skip synced files, checked in jbhirsh/ci.
 */
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import type ts from 'typescript';
import { directives } from '../comment-only/code.ts';
import { typescriptFor } from '../comment-only/git.ts';
import { appRoot } from '../lib/app.ts';
import { isMain } from '../lib/entry.ts';
import { trackedFiles } from './files.ts';
import { paragraphsOf } from './markdown.ts';
import { findings, lineOf, quoted, wordsIn, type Finding } from './rules.ts';
import { must } from '../lib/must.ts';

export const MAX_HEADER = 80;
export const MAX_COMMENT = 40;

type TS = typeof ts;

export interface Comment {
  /** the line it starts on */
  line: number;
  /** its words, without the comment marks */
  text: string;
  /** whether it is the file's header */
  header: boolean;
}

const SCRIPT = /\.(?:[cm]?[jt]s|[jt]sx)(?:\.tmpl)?$/;
const HASH = /\.(?:ya?ml|sh)(?:\.tmpl)?$/;
const NOT_OURS = ['__snapshots__', 'gql', 'generated', 'drizzle', 'patches'];
const GENERATED = /@generated|\bdo not (?:hand-)?edit\b|^[^\w\n\r\u2028\u2029]*(?:auto-?)?generated (?:by|from)\b/im;
/** A sentence that starts with a tool's name is prose, though `directives` takes it. */
const NAMES_A_TOOL =
  /^\W*(?:eslint|knip|stryker|jscpd|codeql|type-coverage|dependency-cruiser|depcruise|actionlint|zizmor|webpack|prettier)(?:['’]s|[.,]| (?!disable|enable|restore|ignore)[a-z])/i;

/** Whether a file's comments are read, by its name and its first line. */
export function reads(file: string, text: string): boolean {
  const parts = file.split('/');
  if (parts.some((part) => NOT_OURS.includes(part)) || /\.d\.[cm]?ts$/.test(file)) return false;
  // A fixture that is data may hold anything; a helper in a fixtures folder is code.
  if (parts.includes('fixtures') && !SCRIPT.test(file)) return false;
  if (GENERATED.test(text.split('\n', 5).join('\n'))) return false;
  return SCRIPT.test(file) || HASH.test(file) || file.endsWith('.css') || isShell(file, text);
}

const isShell = (file: string, text: string) => /^#!.*\b(?:ba|z)?sh\b/.test(text) || file.startsWith('.husky/');

/** A comment's lines without its marks, and without the lines a tool reads. */
function wordsOf(lines: string[]): string {
  return lines
    .filter((line) => NAMES_A_TOOL.test(line) || directives(line).length === 0)
    .join('\n')
    .replace(/^@[\w-]+(?:[ \t]+\{[^}\n]*\})?/gm, '\n')
    .trim();
}

/** A block comment's lines, without `/*`, `*` and `*∕`. */
function blockLines(comment: string): string[] {
  return comment
    .replace(/\/\*+!?[ \t]?/, '')
    .replace(/(?<![ \t])[ \t]*(?<!\*)\*+\//, '')
    .split('\n')
    .map((line) => line.replace(/^[ \t]*\*(?!\*)[ \t]?/, ''));
}

/** A run of comments that reads as one, before its marks come off. */
interface Run {
  line: number;
  /** the last line it covers */
  end: number;
  lines: string[];
  /** whether more lines may join it */
  open?: boolean;
  /** whether it sits above the file's first code */
  top: boolean;
}

/** The runs as comments, the first of those above the code marked as the header. */
function comments(runs: Run[]): Comment[] {
  let header = false;
  return runs.flatMap(({ line, lines, top }) => {
    const text = wordsOf(lines);
    if (text === '') return [];
    const first = top && !header;
    header ||= first;
    return [{ line, text, header: first }];
  });
}

/** Adds a comment to the runs: a full-line one carries on the run that ends on the line above. */
function add(runs: Run[], next: Run) {
  const last = runs.at(-1);
  if (last?.open && next.open && next.line === last.end + 1) {
    last.lines.push(...next.lines);
    last.end = next.end;
  } else {
    runs.push(next);
  }
}

function scriptComments(api: TS, file: string, text: string): Comment[] {
  const jsx = /x(?:\.tmpl)?$/.test(file);
  const source = api.createSourceFile(file, text, api.ScriptTarget.Latest, true, jsx ? api.ScriptKind.TSX : undefined);
  const found = new Map<number, ts.CommentRange>();
  // What the page shows as text can look like a comment from a node beside it.
  const shown: ts.Node[] = [];
  const visit = (node: ts.Node) => {
    if (api.isJSDoc(node)) return;
    if (node.kind === api.SyntaxKind.JsxText) shown.push(node);
    else {
      for (const range of [
        ...(api.getLeadingCommentRanges(text, node.pos) ?? []),
        ...(api.getTrailingCommentRanges(text, node.pos) ?? []),
        ...(api.getTrailingCommentRanges(text, node.end) ?? []),
      ]) {
        found.set(range.pos, range);
      }
    }
    node.getChildren(source).forEach(visit);
  };
  visit(source);
  const code = source.statements.find((s) => !api.isImportDeclaration(s));
  const firstCode = code ? code.getStart(source) : text.length;
  const lineAt = (pos: number) => source.getLineAndCharacterOfPosition(pos).line + 1;
  const runs: Run[] = [];
  const written = [...found.values()].filter(({ pos }) => !shown.some((node) => pos >= node.pos && pos < node.end));
  for (const { pos, end, kind } of written.sort((a, b) => a.pos - b.pos)) {
    const raw = text.slice(pos, end);
    const single = kind === api.SyntaxKind.SingleLineCommentTrivia;
    add(runs, {
      line: lineAt(pos),
      end: lineAt(end),
      lines: single ? [raw.replace(/\/{2,}[ \t]?/, '')] : blockLines(raw),
      open: single && /(?:^|\n)[ \t]*$/.test(text.slice(0, pos)),
      top: pos < firstCode,
    });
  }
  return comments(runs);
}

function hashComments(text: string): Comment[] {
  const runs: Run[] = [];
  let top = true;
  for (const [at, line] of text.split('\n').entries()) {
    const comment = /^\s*#(?!!)[ \t]?(.*)/.exec(line);
    if (comment) add(runs, { line: at + 1, end: at + 1, lines: [must(comment[1])], open: true, top });
    else if (!/^(?:#!.*|name:.*|description:.*|---|\s*)$/.test(line)) top = false;
  }
  return comments(runs);
}

function cssComments(text: string): Comment[] {
  const runs: Run[] = [];
  const lineAt = (pos: number) => text.slice(0, pos).split('\n').length;
  let top = true;
  let after = 0;
  for (const match of text.matchAll(/("(?:\\[\s\S]|[^"\\\n])*"|'(?:\\[\s\S]|[^'\\\n])*')|\/\*[\s\S]*?\*\//g)) {
    if (match[1] !== undefined) continue;
    top &&= /^(?:\s|@(?:import|charset)[^;]*;)*$/.test(text.slice(after, match.index));
    after = match.index + match[0].length;
    const line = lineAt(match.index);
    runs.push({ line, end: line, lines: blockLines(match[0]), top });
  }
  return comments(runs);
}

/** A file's comments. `api` is needed for a script, and only for one. */
export function commentsOf(api: TS, file: string, text: string): Comment[] {
  if (SCRIPT.test(file)) return scriptComments(api, file, text);
  if (file.endsWith('.css')) return cssComments(text);
  return hashComments(text);
}

/** What is wrong with one comment. */
export function commentFindings({ text, header }: Comment): Finding[] {
  const paragraphs = paragraphsOf(text);
  const count = paragraphs.reduce((sum, p) => sum + wordsIn(quoted(p)), 0);
  const max = header ? MAX_HEADER : MAX_COMMENT;
  const long =
    count > max
      ? [{ text, problem: `a ${header ? 'header' : 'comment'} of ${count} words, over ${max}: cut what the code says` }]
      : [];
  return [...long, ...findings(paragraphs, { doc: true })];
}

/** The files jbhirsh/ci writes into the apps, when `root` is not jbhirsh/ci itself. */
function synced(root: string): Set<string> {
  if (existsSync(path.join(root, 'sync/manifest.json'))) return new Set();
  const manifest = JSON.parse(readFileSync(path.join(import.meta.dirname, '../sync/manifest.json'), 'utf8')) as {
    files: { path: string }[];
  };
  return new Set(manifest.files.map((f) => f.path));
}

export type Placed = Finding & { file: string; line: number };

/** What is wrong in the comments of the repo at `root`, or of the files and folders in `only`. */
export function repoCommentFindings(root: string, only: string[] = []): Placed[] {
  const api = typescriptFor(root) as TS;
  const skip = synced(root);
  const asked = (file: string) => only.length === 0 || only.some((o) => file === o || file.startsWith(`${o}/`));
  return trackedFiles(root)
    .filter((file) => !skip.has(file) && asked(file))
    .flatMap((file) => {
      const text = readFileSync(path.join(root, file), 'utf8');
      if (!reads(file, text)) return [];
      return commentsOf(api, file, text).flatMap((comment) =>
        commentFindings(comment).map((f) => ({ ...f, file, line: comment.line })),
      );
    });
}

/** Runs the check and returns the exit code. */
export function cli(argv: string[], root = appRoot(), log: (line: string) => void = console.log): number {
  const only = argv.map((a) => path.relative(root, path.resolve(root, a)));
  const found = repoCommentFindings(root, only);
  for (const f of found) log(`${f.file}:${f.line}: ${lineOf(f)}`);
  log(found.length === 0 ? 'comments: nothing to fix.' : `comments: ${found.length} to fix.`);
  return found.length === 0 ? 0 : 1;
}

if (isMain(import.meta.url)) process.exitCode = cli(process.argv.slice(2));
