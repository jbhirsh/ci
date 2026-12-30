// Claude Review's coverage check: which changed files the review never read, from its own tool
// calls. Added after a review saw tests only in `--stat` (sift #188, twice). Strict: a doubtful
// call reads nothing, since a wrong "read" passes a skipped test.
//
// CLI: `node coverage.ts <execution file>...`, changed files on stdin; prints those no pass read.
// Env: REPO_DIR, SKIP, CARRIED, REMOVED (one per line). An unreadable execution file counts as
// nothing read.

import { readFileSync } from 'node:fs';
import { readAll } from '../lib/actions.ts';
import { isMain } from '../lib/entry.ts';
import { must } from '../lib/must.ts';

export type ToolCall = {
  name: string;
  input: Record<string, unknown>;
  /** The call's result as text, when the execution file had one. */
  result?: string;
  /** The call failed (denied, cancelled, an error). */
  failed?: boolean;
};

/**
 * Whether a glob (`*`, `**`, `?`) matches a whole path. Unlike lib/match.ts it matches inside dot
 * folders, so `skip` globs keep their meaning. No backtracking.
 */
export function globMatches(glob: string, path: string): boolean {
  // ends[n]: the glob read so far matches the path's first n characters.
  let ends = [true, ...[...path.split('')].map(() => false)];
  for (let i = 0; i < glob.length; i++) {
    const ch = glob[i];
    if (ch === '*' && glob[i + 1] === '*') {
      // `**/` matches no folder or any number of them; a trailing `**` anything.
      const folders = glob[i + 2] === '/';
      let before = false;
      ends = ends.map((end, n) => {
        const next = folders ? end || (before && path[n - 1] === '/') : end || before;
        before ||= end;
        return next;
      });
      i += folders ? 2 : 1;
    } else if (ch === '*') {
      let open = false;
      ends = ends.map((end, n) => (open = end || (open && path[n - 1] !== '/')));
    } else {
      const fits = (c: string) => (ch === '?' ? c !== '/' : c === ch);
      ends = ends.map((_, n) => n > 0 && must(ends[n - 1]) && fits(must(path[n - 1])));
    }
  }
  return must(ends[path.length]);
}

/**
 * The files a review must read: changed, less skippable and the app's `skip` globs.
 */
export function filesToRead(changed: string[], skip: string[] = []): string[] {
  // Lockfiles and binaries may always be skipped, as the prompt allows.
  const skippable =
    /(^|\/)(package-lock\.json|npm-shrinkwrap\.json|yarn\.lock|pnpm-lock\.yaml|Podfile\.lock)$|\.(png|jpe?g|gif|webp|ico|pdf|svg|ttf|otf|woff2?|mp4|mov)$/i;
  return changed.filter((f) => f && !skippable.test(f) && !skip.some((glob) => globMatches(glob, f)));
}

/**
 * Whether an output starts with the header Claude Code puts on one it cut to
 * a preview.
 */
function isCutOff(output: string): boolean {
  return /^\s*(<persisted-output>|Output too large)/i.test(output);
}

/**
 * The paths a diff call named: none for the whole diff.
 */
function diffPaths(call: ToolCall): string[] {
  return Array.isArray(call.input.paths) ? call.input.paths.map(String) : [];
}

/**
 * Which files a diff of these paths covers: all with none given. The diff tool takes only PR paths
 * (tools.ts), so a path is a file.
 */
function covered(paths: string[], files: string[]): string[] {
  return paths.length === 0 ? files : files.filter((f) => paths.includes(f));
}

/**
 * Whether `--stat` output holds a file's line (`<path> | <n> ---`) by its
 * whole path.
 */
function hasStatLine(output: string, file: string): boolean {
  return output.split('\n').some((line) => {
    // The leading space may be trimmed off the output's first line.
    const text = line.startsWith(' ') ? line.slice(1) : line;
    return text.startsWith(file) && /^ +\| /.test(text.slice(file.length));
  });
}

/**
 * Which files one tool call read.
 *
 * @param call
 * @param needed the files to read
 * @param deleted those of them the PR deletes, which a listing covers
 * @param output the call's output, '' when it was cut to a preview
 */
function filesReadBy(call: ToolCall, needed: string[], deleted: string[], output: string): string[] {
  // Only successful whole calls (or saved output then Read) count. Those: unbounded Read,
  // `mcp__review__diff` (all parts), HEAD `show`. Deletions also count via `diff_list` or
  // whole-path `diff_stat` lines: shortened paths are ambiguous. Reading deleted files whole only
  // spent turns (BoardGames #307).
  switch (call.name) {
    case 'mcp__review__diff':
      return covered(diffPaths(call), needed);
    case 'mcp__review__show':
      // The base version isn't the change.
      return call.input.ref === 'HEAD' ? needed.filter((f) => f === call.input.path) : [];
    case 'mcp__review__diff_list':
      return deleted;
    case 'mcp__review__diff_stat':
      return deleted.filter((f) => hasStatLine(output, f));
  }
  return [];
}

/**
 * Whether a call asked the reviewer's diff tool for one part of a long
 * diff.
 */
function isPart(call: ToolCall): boolean {
  return call.name === 'mcp__review__diff' && call.input.part !== undefined;
}

/**
 * The diffs read whole in parts: every part of the same paths, 1 to N,
 * came back without being cut. Each as its paths.
 */
function partedDiffs(calls: ToolCall[]): string[][] {
  // The first line of a part of a long diff (tools.ts partHeader).
  const header = /^Part (\d+) of (\d+) of this diff\.\n/;
  const byPaths: Map<string, { of: number; seen: Set<number>; paths: string[] }> = new Map();
  for (const call of calls) {
    if (call.failed || !isPart(call)) continue;
    // A part the SDK cut reads nothing. Parts stay at 20 KB, so
    // this shouldn't happen.
    if (isCutOff((call.result ?? '').replace(header, ''))) continue;
    const m = header.exec(call.result ?? '');
    if (!m || Number(m[1]) !== call.input.part) continue;
    const paths = diffPaths(call);
    const key = JSON.stringify(paths);
    const entry = byPaths.get(key) ?? { of: Number(m[2]), seen: new Set(), paths };
    if (entry.of !== Number(m[2])) continue;
    entry.seen.add(Number(m[1]));
    byPaths.set(key, entry);
  }
  return [...byPaths.values()]
    .filter((e) => e.of > 0 && [...Array(e.of).keys()].every((i) => e.seen.has(i + 1)))
    .map((e) => e.paths);
}

/**
 * Path relative to the repo, for a Read of an absolute path inside it.
 */
function relative(path: string, repoDir: string): string {
  const root = repoDir.replace(/(?<!\/)\/+$/, '');
  return path.startsWith(`${root}/`) ? path.slice(root.length + 1) : path.replace(/^\.\//, '');
}

/**
 * The path a Read that worked opened, whole or (with `part`) in part.
 */
function readPath(call: ToolCall, part: boolean): string | null {
  if (call.name !== 'Read' || call.failed || typeof call.input.file_path !== 'string') return null;
  if (!part && (call.input.offset !== undefined || call.input.limit !== undefined)) return null;
  return call.input.file_path;
}

/**
 * The changed files the review never read, in the order given.
 *
 * @param changed
 * @param calls
 * @param options removed: the changed files the PR deletes, which a listing
 *   covers
 */
export function unreadFiles(
  changed: string[],
  calls: ToolCall[],
  {
    repoDir,
    skip = [],
    carried = [],
    removed = [],
  }: { repoDir: string; skip?: string[]; carried?: string[]; removed?: string[] },
): string[] {
  const done = new Set(carried);
  const needed = filesToRead(changed, skip).filter((f) => !done.has(f));
  const gone = new Set(removed);
  const deleted = needed.filter((f) => gone.has(f));
  const paths = (part: boolean) => calls.map((c) => readPath(c, part)).filter((p): p is string => p !== null);
  // A saved full output too long for one Read is read in parts.
  const opened = new Set(paths(true));
  const read = new Set(paths(false).map((p) => relative(p, repoDir)));
  // A long diff comes in numbered parts, counting once every part of
  // the call was read.
  for (const named of partedDiffs(calls)) {
    for (const file of covered(named, needed)) read.add(file);
  }
  for (const call of calls) {
    if (call.failed || isPart(call)) continue;
    const result = call.result ?? '';
    const cut = isCutOff(result);
    if (cut) {
      // The saved path is in the header, not anywhere in the diff.
      const saved = /saved to:?\s*(\S+)/i.exec(result.slice(0, 400))?.[1];
      if (!saved || !opened.has(saved)) continue;
    }
    for (const file of filesReadBy(call, needed, deleted, cut ? '' : result)) read.add(file);
  }
  return needed.filter((f) => !read.has(f));
}

function resultText(content: unknown): string {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) {
    const parts: unknown[] = content;
    return parts
      .map((part) => {
        const text = (part as { text?: unknown } | null | undefined)?.text;
        return typeof text === 'string' ? text : '';
      })
      .join('\n');
  }
  return '';
}

/**
 * The tool calls in a pass's execution file (the SDK's message list), each
 * with its result. Unknown shapes are skipped, not fatal.
 */
export function toolCalls(execution: unknown): ToolCall[] {
  const uses: { id: string; call: ToolCall }[] = [];
  const results: Map<string, { text: string; failed: boolean }> = new Map();
  const visit = (node: unknown) => {
    if (!node || typeof node !== 'object') return;
    const o = node as Record<string, unknown>;
    if (o.type === 'tool_use' && typeof o.name === 'string' && o.input && typeof o.input === 'object') {
      uses.push({
        id: String((o.id as string | number | undefined) ?? ''),
        call: { name: o.name, input: o.input as Record<string, unknown> },
      });
    } else if (o.type === 'tool_result' && typeof o.tool_use_id === 'string') {
      results.set(o.tool_use_id, { text: resultText(o.content), failed: o.is_error === true });
    }
    Object.values(o).forEach(visit);
  };
  visit(execution);
  return uses.map(({ id, call }) => {
    const result = results.get(id);
    // No result at all: cancelled before it ran.
    return result ? { ...call, result: result.text, failed: result.failed } : { ...call, failed: true };
  });
}

/**
 * The CLI: the unread files, given the changed ones (stdin's text), the
 * execution files and the environment.
 */
export function main(
  executionFiles: string[],
  stdin: string,
  env: Record<string, string | undefined>,
  warn: (message: string) => void,
): string[] {
  // Blank lines name no file: filesToRead drops them.
  const changed = stdin.split('\n').map((line) => line.trim());
  const calls = executionFiles
    .map((file) => {
      try {
        const parsed: unknown = JSON.parse(readFileSync(file, 'utf8'));
        return toolCalls(parsed);
      } catch {
        warn(`Could not read the execution file ${file}.\n`);
        return null;
      }
    })
    .filter((read): read is ToolCall[] => read !== null)
    .flat();
  const lines = (value: string | undefined) => (value ?? '').split('\n').map((line) => line.trim());
  return unreadFiles(changed, calls, {
    repoDir: env.REPO_DIR || process.cwd(),
    skip: lines(env.SKIP),
    carried: lines(env.CARRIED),
    removed: lines(env.REMOVED),
  });
}

/* c8 ignore start: the CLI's three lines, run by action.yml */
if (isMain(import.meta.url)) {
  const unread = main(process.argv.slice(2), await readAll(), process.env, (m) => process.stderr.write(m));
  if (unread.length > 0) process.stdout.write(`${unread.join('\n')}\n`);
}
/* c8 ignore stop */
