// Claude Review's coverage check: which changed files the review never read.
// The prompt (prompt.md) says to read every changed file's diff, tests
// included, yet a review once passed a PR having opened only its source
// files and seen the tests in `--stat` (sift #188, twice). This reads the
// review's own tool calls from the execution file (sdk.ts's: the SDK's
// messages), so the action can send it back for what it missed
// (followup.md) and fail the check on a file still unread after that.
//
// CLI: `node coverage.ts <execution file>...`, the PR's changed files on
// stdin, one per line; prints each changed file no pass read, one per line.
// REPO_DIR names the checkout (default the working directory), SKIP the
// app's extra skippable globs, one per line (`review.skip` in
// `.github/ci.json`, read by settings.ts), CARRIED the files an earlier
// review read whose part of the diff hasn't changed since, one per line
// (carry.ts): those needn't be read again; REMOVED the files the PR
// deletes, one per line (below). A missing or unreadable execution file
// counts as a review that read nothing.
//
// Strict on purpose: a call it can't be sure of reads nothing. The cost of
// a wrong "unread" is a second pass that reads the file again; the cost of
// a wrong "read" is a skipped test passing review. A file counts as read
// only through a call that succeeded and came back whole (or whose saved
// full output was then opened), and that was one of:
//   - Read of the file itself, whole (no offset or limit);
//   - `mcp__review__diff`, naming the file (no path: every file); a long one
//     only once every numbered part of it was read;
//   - `mcp__review__show` of HEAD, the file as the PR leaves it.
// Those tools (tools.ts) run git in the checkout, on the PR's own range.
// The reviewer has no Bash (sdk.ts), so no command line is judged here.
// A cut-off output's saved file counts once a Read opened it, in parts or
// whole: a diff too long for one Read must be read in parts.
// A file the PR deletes is covered by any of those, or by a listing that
// shows it went: `mcp__review__diff_list` (`git diff --name-status`), or
// `mcp__review__diff_stat` where its output holds the file's stat line by
// its whole path: `--stat` shortens a long path (`.../x.ts`), which could
// be any file. A stat cut to a preview counts for nothing, its saved file
// opened or not. A deleted file's old contents are gone from what the PR
// leaves, so reading them whole only spent turns (four of the six files
// BoardGames #307's check failed on were deleted ones); the prompt still has
// the review look at why a test was deleted.

import { readFileSync } from 'node:fs';
import { readAll } from '../lib/actions.ts';
import { isMain } from '../lib/entry.ts';

export type ToolCall = {
  name: string;
  input: Record<string, unknown>;
  /** The call's result as text, when the execution file had one. */
  result?: string;
  /** The call failed (denied, cancelled, an error). */
  failed?: boolean;
};

/**
 * Whether a glob (`*` within a folder, `**` across folders, `?` one
 * character) matches a whole repo-relative path. It matches inside dot folders
 * (`**` covers `.github/`), which lib/match.ts doesn't, so an app's review
 * `skip` globs keep their meaning: that's why review has its own. It walks the
 * path once per part of the glob, so no glob can make it backtrack.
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
      ends = ends.map((_, n) => n > 0 && ends[n - 1] && fits(path[n - 1]));
    }
  }
  return ends[path.length];
}

/**
 * The files a review must read: the changed ones less the skippable (and
 * less what matches one of the app's `skip` globs: its generated files).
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
 * Which of the files a diff of these paths covers: every file with no path,
 * else those named. The diff tool takes only paths the PR changes (tools.ts),
 * so a path is a file's own name, not a folder to look under.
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
 * Which files one of the reviewer's tool calls read (none: an empty list).
 *
 * @param call
 * @param needed the files to read
 * @param deleted those of them the PR deletes, which a listing covers
 * @param output the call's output, '' when it was cut to a preview
 */
function filesReadBy(call: ToolCall, needed: string[], deleted: string[], output: string): string[] {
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
    // A part the SDK cut after all reads nothing. Parts are kept to 20 KB,
    // under the SDK's own limit, so this shouldn't happen; a diff that only
    // mentions those words further down is still read.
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
  const root = repoDir.replace(/\/+$/, '');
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
  // A long diff from the reviewer's diff tool comes in numbered parts; it
  // counts once every part of the same call was read.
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
        id: String(o.id ?? ''),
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
