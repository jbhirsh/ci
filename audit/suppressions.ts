// What hides findings from knip, so the weekly audit can refuse it
// (jbhirsh/ci#34). knip can't show its ignores, so this reads the app's
// knip config, and the JSDoc tags in its code.
//
//     node suppressions.ts [--annotate]
//
// Exits 1 on any suppression; audit/suppressions/action.yml runs it in each
// app's CI.
//
// `entry` stays an allowed escape hatch on purpose; review polices it.

import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { appRoot, requireFromApp } from '../lib/app.ts';
import { parseJsonc } from './jsonc.ts';
import type { CommentRange, Node, SourceFile } from 'typescript';
import { isMain } from '../lib/entry.ts';
import { must } from '../lib/must.ts';

/** The config files knip reads, in the order it looks (knip's KNIP_CONFIG_LOCATIONS). */
export const KNIP_CONFIG_LOCATIONS = [
  'knip.json',
  'knip.jsonc',
  '.knip.json',
  '.knip.jsonc',
  'knip.ts',
  'knip.js',
  'knip.config.ts',
  'knip.config.js',
];

/** The files knip reads tags in (knip's DEFAULT_EXTENSIONS). */
const SOURCE = /\.(js|mjs|cjs|jsx|ts|tsx|mts|cts)$/;

// Found by knip's own rule (buildJSDocTagLookup, knip 6.43): block comments, or own-line `//` comments.
// Unlike knip, a tag above no export counts too. `@internal` only hides under --production, which the audit
// never passes.

/** The tags knip skips an export for. */
const TAGS = new Set(['@public', '@beta', '@alias']);

// Refused, at the root and per workspace: `ignore*` keys, loosened `rules`,
// `include`, `exclude`, `tags` and `cycles.allow`. Also `!` project globs, and
// plugins disabled or naming no tracked file. Entry and reading options are fine.

/** knip's options that are no plugin's name. */
const OPTIONS = new Set([
  '$schema',
  'entry',
  'project',
  'paths',
  'include',
  'exclude',
  'rules',
  'tags',
  'cycles',
  'workspaces',
  'compilers',
  'syncCompilers',
  'asyncCompilers',
  'preprocessor',
  'preprocessorOptions',
  'includeEntryExports',
  'treatConfigHintsAsErrors',
  'treatTagHintsAsErrors',
]);

const DELETE_EXPORT = 'delete each unused export or member, or drop `export` where only its own file uses it.';

/**
 * How to fix each refused option.
 */
function fixFor(key: string) {
  switch (key) {
    case 'ignoreDependencies':
      return "delete it. A package knip calls unused is either used where knip can't see it (load it a way knip reads: an import, or a package script) or really unused (uninstall it). One it calls unlisted goes in package.json.";
    case 'ignore':
    case 'ignoreFiles':
      return 'delete it: delete each file it names, or reach it from an `entry`.';
    case 'ignoreBinaries':
    case 'ignoreGlobalBinaries':
      return "delete it, and list each binary's package in devDependencies.";
    case 'ignoreUnresolved':
      return 'delete it, and fix each import path, or the `paths` alias it needs.';
    case 'ignoreMembers':
    case 'ignoreExportsUsedInFile':
    case 'ignoreIssues':
    case 'tags':
      return `delete it, and ${DELETE_EXPORT}`;
    case 'ignoreWorkspaces':
      return 'delete it, and give each workspace its `entry`.';
    case 'rules':
    case 'include':
    case 'exclude':
      return 'delete it, so knip reports every issue type at full weight.';
    case 'cycles.allow':
      return 'delete it, and break each cycle.';
    case 'project':
      return 'delete the negation, so knip reads every file.';
    default:
      return key.startsWith('ignore')
        ? 'delete it, and fix what it hides.'
        : 'delete it, so the plugin reads its config.';
  }
}

export type Suppression = {
  /** the config or source file */
  file: string;
  /** where (1-based; empty when unknown) */
  lines: number[];
  /** the option's path, or the tag */
  option: string;
  /** what it names, when that says more */
  values: string[];
  fix: string;
};

const isRecord = (value: unknown) => typeof value === 'object' && value !== null && !Array.isArray(value);

const strings = (value: unknown) => (Array.isArray(value) ? value : [value]).filter((v) => typeof v === 'string');

/**
 * A value as a short list for the message.
 */
function shown(value: unknown): string[] {
  if (Array.isArray(value)) return value.map((v) => (typeof v === 'string' ? v : JSON.stringify(v)));
  if (isRecord(value)) return Object.keys(value as object);
  return [JSON.stringify(value)];
}

/** Part of a knip config that hides findings: where it is, what it says, and what to do instead. */
type Hidden = { path: string[]; values: string[]; fix: string };

/**
 * A knip config's suppressions, `path` naming option keys from the root.
 * `tracked` lists repository files, to check plugin configs name real ones.
 *
 * @param config the parsed config, untrusted in shape
 * @param tracked
 */
export function knipSuppressions(config: unknown, tracked: string[] = []): Hidden[] {
  const found: Hidden[] = [];
  /**
   * @param scope
   * @param at
   * @param dir the workspace's folder, for plugin configs
   */
  const scan = (scope: unknown, at: string[], dir: string) => {
    if (!isRecord(scope)) return;
    for (const [key, value] of Object.entries(scope as Record<string, unknown>)) {
      const where = [...at, key];
      if (key !== 'workspaces') found.push(...hiddenBy(key, value, where, { dir, tracked }));
      else if (isRecord(value)) {
        for (const [name, workspace] of Object.entries(value as Record<string, unknown>)) {
          scan(workspace, [...where, name], path.posix.join(dir, name));
        }
      }
    }
  };
  scan(config, [], '.');
  return found;
}

/** What one key of a config or workspace hides, at `where`. */
function hiddenBy(key: string, value: unknown, where: string[], from: { dir: string; tracked: string[] }): Hidden[] {
  if (key.startsWith('ignore') || key === 'include' || key === 'exclude' || key === 'tags') {
    return [{ path: where, values: shown(value), fix: fixFor(key) }];
  }
  if (key === 'rules') {
    const values = looseRules(value);
    return values.length > 0 ? [{ path: where, values, fix: fixFor('rules') }] : [];
  }
  if (key === 'cycles') {
    if (!isRecord(value) || !('allow' in (value as object))) return [];
    const allow = (value as Record<string, unknown>).allow;
    return [{ path: [...where, 'allow'], values: shown(allow), fix: fixFor('cycles.allow') }];
  }
  if (key === 'project') {
    const negated = strings(value).filter((glob) => glob.startsWith('!'));
    return negated.length > 0 ? [{ path: where, values: negated, fix: fixFor('project') }] : [];
  }
  if (OPTIONS.has(key)) return [];
  const plugin = pluginSuppression(value, from.dir, from.tracked);
  if (!plugin) return [];
  const negation = must(plugin[0]).startsWith('project: ');
  return [{ path: where, values: plugin, fix: fixFor(negation ? 'project' : key) }];
}

/** The rules a `rules` setting turns below `error`. */
function looseRules(value: unknown): string[] {
  if (!isRecord(value)) return shown(value);
  return Object.entries(value as Record<string, unknown>)
    .filter(([, v]) => v !== 'error')
    .map(([type, v]) => `${type}: ${JSON.stringify(v)}`);
}

/** What a plugin's setting hides, or null: false, a `!` `project` glob, or a `config` naming no tracked file. */
function pluginSuppression(value: unknown, dir: string, tracked: string[]): string[] | null {
  if (value === false) return ['false'];
  if (isRecord(value)) {
    const negated = strings((value as Record<string, unknown>).project).filter((glob) => glob.startsWith('!'));
    if (negated.length > 0) return negated.map((glob) => `project: ${glob}`);
  }
  const config = pluginConfig(value);
  if (config === undefined) return null;
  const globs = strings(config).map((glob) => path.posix.normalize(path.posix.join(dir, glob)));
  const real = tracked.some((file) => globs.some((glob) => path.posix.matchesGlob(file, glob)));
  return real ? null : [`config: ${JSON.stringify(config)}, which names no tracked file`];
}

/** The config files a plugin's setting names, if it names any. */
function pluginConfig(value: unknown): unknown {
  if (typeof value === 'string' || Array.isArray(value)) return value;
  return isRecord(value) ? (value as Record<string, unknown>).config : undefined;
}

export type TypeScript = typeof import('typescript');

/**
 * Tags knip skips an export for, with their lines. Parses with the app's TypeScript, so regexes, JSX and templates
 * can't confuse it.
 *
 * @param text
 * @param ts
 * @param fileName for its extension: JSX and plain JS parse as such
 */
export function suppressionTags(text: string, ts: TypeScript, fileName = 'file.ts'): { tag: string; line: number }[] {
  // The script kind (TSX, JSX, JS, TS) is read off the file name's extension.
  const source = ts.createSourceFile(fileName, text, ts.ScriptTarget.Latest);
  const { comments, jsxText } = commentsIn(source, text, ts);
  const found: { tag: string; line: number }[] = [];
  const ranges = comments
    .filter(({ pos }) => !jsxText.some(([start, end]) => pos >= start && pos < end))
    .sort((a, b) => a.pos - b.pos);
  for (const range of ranges) {
    if (!tagsCount(text, range, ts)) continue;
    for (const { 0: tag, index } of text.slice(range.pos, range.end).matchAll(/@[A-Za-z0-9_]*/g)) {
      if (TAGS.has(tag)) {
        found.push({ tag, line: source.getLineAndCharacterOfPosition(range.pos + index).line + 1 });
      }
    }
  }
  return found;
}

/** Every comment of a parsed file, and the spans of its JSX text, where nothing is a comment. */
function commentsIn(source: SourceFile, text: string, ts: TypeScript) {
  const comments: Map<number, CommentRange> = new Map();
  const jsxText: [number, number][] = [];
  const add = (ranges: CommentRange[] | undefined) => {
    ranges?.forEach((range) => comments.set(range.pos, range));
  };
  const visit = (node: Node) => {
    if (node.kind === ts.SyntaxKind.JsxText) jsxText.push([node.pos, node.end]);
    add(ts.getLeadingCommentRanges(text, node.pos));
    add(ts.getTrailingCommentRanges(text, node.end));
    for (const child of node.getChildren(source)) visit(child);
  };
  visit(source);
  return { comments: [...comments.values()], jsxText };
}

/** Whether knip reads tags in this comment: a block, or a line comment with only space before it. */
function tagsCount(text: string, { pos, kind }: CommentRange, ts: TypeScript) {
  if (kind !== ts.SyntaxKind.SingleLineCommentTrivia) return true;
  const lineStart = text.slice(0, pos).lastIndexOf('\n') + 1;
  return /^[ \t]*$/.test(text.slice(lineStart, pos));
}

/** A string of a JSON text from its opening quote, closed or cut off by the end of the text. */
const STRING = /"[^"\\]*(?:\\[\s\S]?[^"\\]*)*"?/y;

/** The next thing that isn't space or a comment, from `from`: where it is, and the newlines passed. */
function skipTrivia(text: string, from: number): { at: number; lines: number } {
  let at = from;
  let lines = 0;
  for (;;) {
    if (/\s/.test(text.charAt(at))) {
      if (text[at] === '\n') lines++;
      at++;
    } else if (text.startsWith('//', at)) {
      const newline = text.indexOf('\n', at);
      at = newline === -1 ? text.length : newline;
    } else if (text.startsWith('/*', at)) {
      const close = text.indexOf('*/', at + 2);
      const stop = close === -1 ? text.length : close + 2;
      lines += text.slice(at, stop).split('\n').length - 1;
      at = stop;
    } else return { at, lines };
  }
}

/** The objects and arrays open around a point, each with the key or index it is at. */
type Frames = { array: boolean; key: string; index: number }[];

/** Opens, closes or moves on a frame for the punctuation `c`. */
function step(stack: Frames, c: string) {
  if (c === '{' || c === '[') stack.push({ array: c === '[', key: '', index: 0 });
  else if (c === '}' || c === ']') stack.pop();
  else if (c === ',') {
    const top = stack.at(-1);
    if (top?.array) top.index++;
  }
}

/** Each JSON(C) object key's first line, by its NUL-joined key path. */
export function keyLines(text: string): Map<string, number> {
  const lines: Map<string, number> = new Map();
  const stack: Frames = [];
  let line = 1;
  let i = 0;
  const skip = () => {
    const next = skipTrivia(text, i);
    i = next.at;
    line += next.lines;
  };
  for (;;) {
    skip();
    const c = text[i];
    if (c === undefined) break;
    if (c !== '"') {
      step(stack, c);
      i++;
      continue;
    }
    const at = line;
    // Up to the closing quote, an escape taking the character after it; to the end if none.
    STRING.lastIndex = i;
    const raw = (STRING.exec(text) as RegExpExecArray)[0];
    i += raw.length;
    const top = stack.at(-1);
    skip();
    if (top && !top.array && text[i] === ':') {
      const key: unknown = JSON.parse(raw);
      top.key = String(key);
      const keys = stack.map((frame) => (frame.array ? String(frame.index) : frame.key));
      const id = keys.join('\0');
      if (!lines.has(id)) lines.set(id, at);
    }
  }
  return lines;
}

// A knip.ts or knip.js config can't be read without running it, so it is refused, pointing to knip.jsonc.

/**
 * The app's knip config: the first of knip's locations that exists, else
 * package.json's `knip` key, else none.
 */
export function readKnipConfig(root: string): { file: string; keys: string[]; text: string; config: unknown } | null {
  const file = KNIP_CONFIG_LOCATIONS.find((name) => existsSync(path.join(root, name)));
  if (file && /\.(ts|js)$/.test(file)) {
    throw new Error(
      `${file} can't be read without running it, so the audit can't check what it hides: move the config to knip.jsonc.`,
    );
  }
  const read = (name: string) => readFileSync(path.join(root, name), 'utf8');
  const parse = (name: string, text: string) => {
    try {
      return parseJsonc(text);
    } catch (error) {
      throw new Error(`${name} doesn't parse: ${(error as Error).message}`, {
        cause: error,
      });
    }
  };
  if (file) {
    const text = read(file);
    return { file, keys: [], text, config: parse(file, text) };
  }
  if (!existsSync(path.join(root, 'package.json'))) return null;
  const text = read('package.json');
  const pkg = parse('package.json', text);
  if (!isRecord(pkg) || !('knip' in (pkg as object))) return null;
  return {
    file: 'package.json',
    keys: ['knip'],
    text,
    config: (pkg as Record<string, unknown>).knip,
  };
}

/** The app's own TypeScript JavaScript API (TypeScript 6's where aliased). */
function appTypeScript(root: string): TypeScript {
  try {
    return requireFromApp('typescript', root) as TypeScript;
  } catch (error) {
    throw new Error(
      "the app's typescript isn't installed: the scan reads comments with it, so it runs after the app's npm ci",
      { cause: error },
    );
  }
}

/**
 * Every suppression in the app at `root`: its knip config's, then its code's.
 */
export function suppressions(
  root: string,
  {
    listFiles = gitFiles,
    typescript = () => appTypeScript(root),
  }: {
    /** the repository's tracked files */
    listFiles?: (root: string) => string[];
    /** the TypeScript that reads its code */
    typescript?: () => TypeScript;
  } = {},
): { config: string; list: Suppression[] } {
  const tracked = listFiles(root);
  const knip = readKnipConfig(root);
  const list: Suppression[] = [];
  if (knip) {
    const lines = keyLines(knip.text);
    for (const s of knipSuppressions(knip.config, tracked)) {
      const line = lines.get([...knip.keys, ...s.path].join('\0'));
      list.push({
        file: knip.file,
        lines: line ? [line] : [],
        option: s.path.join('.'),
        values: s.values,
        fix: s.fix,
      });
    }
  }
  const sources = tracked.filter((name) => SOURCE.test(name) && existsSync(path.join(root, name)));
  const ts = sources.length > 0 ? typescript() : undefined;
  for (const file of sources) {
    const byTag: Map<string, number[]> = new Map();
    const text = readFileSync(path.join(root, file), 'utf8');
    for (const { tag, line } of suppressionTags(text, ts as TypeScript, file)) {
      byTag.set(tag, [...(byTag.get(tag) ?? []), line]);
    }
    for (const [tag, lines] of byTag) {
      list.push({
        file,
        lines,
        option: tag,
        values: [],
        fix: `delete the tag. Export only what something in the repo imports (drop \`export\` where only its own file uses it), or make the file that imports it an \`entry\`.`,
      });
    }
  }
  return { config: knip?.file ?? 'knip’s config', list };
}

/**
 * The repository's tracked files.
 */
function gitFiles(root: string) {
  return execFileSync('git', ['ls-files', '-z'], { cwd: root, encoding: 'utf8' }).split('\0').filter(Boolean);
}

/** Text as a code span, so a glob's `**` isn't emphasis and `@public` mentions nobody. */
const code = (text: string) => {
  // A run of backticks inside needs a longer fence, and spaces inside it.
  const longest = Math.max(0, ...(text.match(/`+/g) ?? []).map((run) => run.length));
  const fence = '`'.repeat(longest + 1);
  return longest > 0 ? `${fence} ${text} ${fence}` : `${fence}${text}${fence}`;
};

/** What the suppressions are and how to fix each, for the PR step and weekly run. */
export function suppressionsMessage({ config, list }: { config: string; list: Suppression[] }) {
  const inConfig = list.some((s) => s.file === config);
  const inCode = list.some((s) => s.file !== config);
  const subject = [inConfig && config, inCode && 'the code'].filter(Boolean).join(' and ');
  return [
    `${subject} ${inConfig && inCode ? 'hide' : 'hides'} what the weekly audit should find. Fix each finding instead of suppressing it (shared rules, "Fix weekly-audit findings rather than suppressing them"):`,
    ...list.map((s) => {
      const where = s.lines.length > 0 ? `${s.file}:${s.lines.join(', ')}` : s.file;
      const values = s.values.length > 0 ? ` (${s.values.map(code).join(', ')})` : '';
      return `- ${code(where)} ${code(s.option)}${values}: ${s.fix}`;
    }),
    '`entry`, `project` and `paths` stay allowed: they tell knip where code starts.',
  ].join('\n');
}

/**
 * GitHub's `::error` lines, one per place, for the PR's diff.
 */
export function annotations(list: Suppression[]) {
  // GitHub's workflow-command escaping: the message's, and a property's,
  // which also escapes the `,` and `:` that would end it.
  const escape = (text: string) => text.replace(/%/g, '%25').replace(/\r/g, '%0D').replace(/\n/g, '%0A');
  const property = (text: string) => escape(text).replace(/:/g, '%3A').replace(/,/g, '%2C');
  return list.flatMap((s) =>
    (s.lines.length > 0 ? s.lines : [1]).map(
      (line) => `::error file=${property(s.file)},line=${line}::${escape(`${s.option} hides knip findings: ${s.fix}`)}`,
    ),
  );
}

/**
 * Runs the scan on the app and returns the exit code.
 */
export function cli(argv: string[], root: string = appRoot(), log: (line: string) => void = console.log) {
  const found = suppressions(root);
  if (found.list.length === 0) {
    log(`No knip suppressions in ${found.config} or the code.`);
    return 0;
  }
  if (argv.includes('--annotate')) for (const line of annotations(found.list)) log(line);
  log(suppressionsMessage(found));
  return 1;
}

if (isMain(import.meta.url)) {
  process.exitCode = cli(process.argv.slice(2));
}
