// Picks a PR's Stryker `--mutate` entries: changed files (since merge base) the `mutate` globs
// select. Reading those globs keeps the PR scope from drifting from the sweep's.
//
//     node scope.ts <base ref>
//
// Run in the app's checkout, or APP_ROOT. Prints the entries, and writes the step outputs `run` (true/false),
// `mutate` (the entries comma-joined) and `reason` (changed, smoke or none). It lists what tests may
// no longer catch in reports/stryker-caught.json (caught.ts), and their files in the `retest` output.

import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import type ts from 'typescript';
import { setOutput } from '../lib/actions.ts';
import { appRoot, importFromApp } from '../lib/app.ts';
import { commentOnly } from '../comment-only/code.ts';
import { typescriptFor } from '../comment-only/git.ts';
import { matches } from '../lib/match.ts';
import { BASELINE, EXPECTED, MOST_CAUGHT, caughtBy, joined, sampled } from './caught.ts';
import type { Caught } from './caught.ts';
import { inRanges, parseReport, parseScope, readText } from './report.ts';
import { SUPPORT, weakened } from './weakened.ts';
import { readSettings, readStrykerConfig, wiringGlobs } from './settings.ts';
import type { Settings } from './settings.ts';
import type { LineRange, Report } from './report.ts';
import { isMain } from '../lib/entry.ts';

/**
 * Whether the ordered `mutate` globs select `file` (a repo-relative path).
 */
export function inMutateScope(file: string, patterns: string[]) {
  // Applied as Stryker does: in order, `!` removing earlier selections, dotfiles never matched.
  let selected = false;
  for (const pattern of patterns) {
    const negated = pattern.startsWith('!');
    if (matches(file, negated ? pattern.slice(1) : pattern)) selected = !negated;
  }
  return selected;
}

/**
 * Whether any of `files` is one the `globs` name.
 */
export function wiringChanged(files: string[], globs: string[]) {
  return files.some((file) => globs.some((glob) => matches(file, glob)));
}

const TEST_FILE = /\.test\.[cm]?[jt]sx?$/;

const SCRIPT_FILE = /\.[cm]?[jt]sx?$/;

/** The extensions a test's subject may have, in the order they're listed. */
const SUBJECT_EXTENSIONS = ['.ts', '.tsx', '.mjs'];

/**
 * The source files a changed file stands for: itself, or a test's subject.
 */
export function subjects(file: string, exists: (file: string) => boolean) {
  // `x.test.ts`, `x.cache.test.ts` and `__tests__/x.test.ts` cover `x.ts`/`x.tsx`/`x.mjs`. The
  // test's own extension doesn't matter, so module and test may be renamed from `.mjs` to `.ts` apart. An
  // infix is stripped only when no source has the full name.
  if (!TEST_FILE.test(file)) return [file];
  const base = file.replace(TEST_FILE, '').replace(/(^|\/)__tests__\//, '$1');
  const sources = (b: string) =>
    SUBJECT_EXTENSIONS.map((extension) => b + extension).filter((c) => !TEST_FILE.test(c) && exists(c));
  const exact = sources(base);
  return exact.length > 0 ? exact : sources(base.replace(/\.[\w-]+$/, ''));
}

// What a module's text loads: `from`, `import`, `require` and the runners' `importActual`, of a
// relative path. A type-only import loads nothing, and nor does `vi.mock`.
const TYPE_ONLY = /^\s*(?:import|export)\s+type\s[^'";=]*\bfrom\s*['"][^'"]*['"]/gm;
const IMPORTED =
  /(?:\bfrom|\bimport|\b(?:require|requireActual|importActual)(?:<[^()]*>)?\s*\()\s*\(?\s*['"](\.{1,2}\/[^'"]+)['"]/g;

/**
 * The files a test at `test` loads by a relative path, as far as `exists` finds them.
 */
export function imported(test: string, text: string, exists: (file: string) => boolean) {
  const found = new Set<string>();
  for (const [, specifier] of text.replace(TYPE_ONLY, '').matchAll(IMPORTED)) {
    const to = path.posix.join(path.posix.dirname(test), specifier);
    // A `.js` or `.mjs` specifier can name a TypeScript file. Without an extension it can be a
    // folder, which `exists` also finds, so it is never tried bare.
    const candidates = to.endsWith('.json')
      ? [to]
      : SCRIPT_FILE.test(to)
        ? [to, ...['.ts', '.tsx'].map((e) => to.replace(/\.m?js$/, e))]
        : [...SUBJECT_EXTENSIONS, '.js', '/index.ts', '/index.tsx'].map((e) => to + e);
    const file = candidates.find(exists);
    if (file !== undefined && !TEST_FILE.test(file)) found.add(file);
  }
  return [...found];
}

/** A file's name without its folder, extension or `.test`, and again without an infix. */
function stems(file: string) {
  const name = path.posix.basename(file).replace(TEST_FILE, '').replace(SCRIPT_FILE, '');
  return [name, name.replace(/\.[\w-]+$/, '')];
}

/**
 * What a deleted test covered in scope: the source it is named for. Else what it imported, for
 * apps with tests in their own folder. None when its named source went too.
 */
export function coveredBy(
  test: string,
  mutate: string[],
  { before, exists }: Pick<ScopeIo, 'before' | 'exists'>,
  removed: string[],
) {
  const inScope = (files: string[]) => files.filter((f) => inMutateScope(f, mutate));
  const named = inScope(subjects(test, exists));
  if (named.length > 0) return named;
  const names = stems(test);
  if (removed.some((f) => !TEST_FILE.test(f) && inMutateScope(f, mutate) && names.includes(stems(f)[0]))) return [];
  return inScope(imported(test, before(test) ?? '', exists));
}

/** A test's text with the folders cut from its relative paths, as a move rewrites them. */
function withoutPaths(text: string) {
  return text.replace(/(['"])\.{1,2}\/(?:[^'"\n]*\/)?([^'"\n/]*)\1/g, "'$2'");
}

/**
 * The line ranges a diff with no context lines (`git diff -U0`) adds to its new side, as
 * `[first, last]` pairs. A hunk that only deletes adds none.
 */
export function addedRanges(diff: string): LineRange[] {
  const ranges: LineRange[] = [];
  for (const [, start, count] of diff.matchAll(/^@@ -\d+(?:,\d+)? \+(\d+)(?:,(\d+))? @@/gm)) {
    const lines = count === undefined ? 1 : Number(count);
    if (lines > 0) ranges.push([Number(start), Number(start) + lines - 1]);
  }
  return ranges;
}

/**
 * `file` as --mutate entries: whole when `ranges` is null, else one `file:first-last` per range.
 * A file that only lost lines has none.
 */
export function mutateEntries(file: string, ranges: LineRange[] | null) {
  return ranges === null ? [file] : ranges.map(([first, last]) => `${file}:${first}-${last}`);
}

/**
 * How the scope reads the repository. `before` is a file at the merge base, or null. `format` is
 * Prettier's output, null when it ignores or can't read it. `ranges` is null for a new file.
 */
export type ScopeIo = {
  before: (file: string) => string | null;
  now: (file: string) => string | null;
  format: (text: string, file: string) => Promise<string | null>;
  exists: (file: string) => boolean;
  ranges: (file: string) => LineRange[] | null;
  /** whether the file's change is comments alone (../comment-only/code.ts) */
  sameCode?: (file: string) => boolean;
  /** `git diff -U0` from `before` to the PR's `file`, or null when the PR has no such file */
  diff?: (file: string, before: string) => string | null;
  /** reads a test's parts, or null before the install (weakened.ts) */
  api?: typeof ts | null;
};

/**
 * Whether `file` changed only in formatting. Any failure counts as a real
 * change.
 */
export async function formatOnly(file: string, { before, now, format }: Pick<ScopeIo, 'before' | 'now' | 'format'>) {
  try {
    const base = before(file);
    if (base === null) return false;
    const formatted = await format(base, file);
    return formatted !== null && formatted === now(file);
  } catch {
    return false;
  }
}

/**
 * The parts a split module passes on: `x.ts`'s `export * from './x-….ts'`. A test of `x` tests them too.
 */
export function parts(file: string, text: string) {
  const [stem] = stems(file);
  return [...text.matchAll(/^export \* from ['"]\.\/([^'"/]+)['"]/gm)]
    .map(([, name]) => name)
    .filter((name) => name.startsWith(`${stem}-`))
    .map((name) => path.posix.join(path.posix.dirname(file), name));
}

/** The files a test covers: its subjects, and the parts each of them passes on. */
export function tested(files: string[], read: ScopeIo['now']) {
  return files.flatMap((file) => [file, ...parts(file, read(file) ?? '')]);
}

/**
 * The --mutate entries for the changed files and the `removed` ones, each in-scope file once, in
 * the order first met. `changed` holds no deletion.
 */
export async function scopeEntries(
  changed: string[],
  { mutate, testSubjects, formatCheck }: { mutate: string[]; testSubjects: boolean; formatCheck: boolean },
  io: ScopeIo,
  removed: string[] = [],
  caught: Caught[] = [],
) {
  // A changed test mutates its subject whole, with the parts it passes on: weakened tests can spare
  // any mutant (`testSubjects`).
  // Else only changed lines. BoardGames' 77 whole components (5,176 mutants) hit a three-hour limit
  // at 52%, saving nothing.
  const lines: Map<string, LineRange[] | null> = new Map();
  for (const file of changed) {
    const isTest = testSubjects && TEST_FILE.test(file);
    const covered = isTest ? tested(subjects(file, io.exists), io.now) : [file];
    const inScope = covered.filter((f) => inMutateScope(f, mutate));
    // Format-only (`formatCheck`) and comment-only changes are left out. New, ignored or unparsable
    // files stay, as does all before Prettier installs. So early runs over-count, and empty scopes
    // skip installing. Only candidates are formatted.
    if (inScope.length === 0 || io.sameCode?.(file) || (formatCheck && (await formatOnly(file, io)))) continue;
    for (const subject of inScope) {
      if (lines.get(subject) === null) continue;
      lines.set(subject, isTest ? null : io.ranges(subject));
    }
  }
  // A deleted test mutates what it covered whole, as the tests left have to kill those mutants.
  if (testSubjects) {
    for (const test of removed.filter((f) => TEST_FILE.test(f))) {
      for (const file of tested(coveredBy(test, mutate, io, removed), io.now)) {
        if (inMutateScope(file, mutate)) lines.set(file, null);
      }
    }
  }
  // What the changed tests caught on main (caught.ts), wherever its source is.
  for (const { file, lines: range } of caught) {
    const known = lines.get(file);
    if (known !== null) lines.set(file, joined([...(known ?? []), range]));
  }
  return fitted(lines);
}

/**
 * Those of `all` a run takes: at most `most`. A sample's line ranges hold other caught mutants, which
 * run too, so what counts is every one the entries hold.
 */
export function budgeted(all: Caught[], cwd: string, most = MOST_CAUGHT) {
  if (all.length <= most) return all;
  const held = (size: number) => {
    const lines: Map<string, LineRange[]> = new Map();
    for (const { file, lines: range } of sampled(all, size)) {
      const ranges = lines.get(file);
      if (ranges) ranges.push(range);
      else lines.set(file, [range]);
    }
    const entries = fitted(new Map([...lines].map(([file, ranges]) => [file, joined(ranges)])));
    const scope = parseScope(entries, cwd);
    return all.filter(({ file, lines: [first, last] }) => {
      const ranges = scope.get(file);
      return ranges && inRanges({ id: '', location: { start: { line: first }, end: { line: last } } }, ranges);
    });
  };
  // The largest sample that holds no more than `most`.
  let [fits, over] = [0, most + 1];
  while (over - fits > 1) {
    const size = Math.floor((fits + over) / 2);
    if (held(size).length <= most) fits = size;
    else over = size;
  }
  return held(fits);
}

/** Linux refuses one argument over 128 KB, and the list is passed as one. */
export const MOST_CHARACTERS = 100_000;

/** The entries for `lines`. Too long a list takes each file from its first line to its last. */
export function fitted(lines: Map<string, LineRange[] | null>) {
  const entries = [...lines].flatMap(([file, ranges]) => mutateEntries(file, ranges));
  if (entries.join(',').length <= MOST_CHARACTERS) return entries;
  return [...lines].flatMap(([file, ranges]) =>
    mutateEntries(file, ranges?.length ? [[ranges[0][0], Math.max(...ranges.map((r) => r[1]))]] : ranges),
  );
}

export type PrScope = {
  entries: string[];
  reason: 'changed' | 'smoke' | 'none';
  /** with main's results, when tests may be weaker: their files, and what they caught there */
  recheck?: { tests: string[]; caught: Caught[] };
};

/**
 * The PR run's entries: its changed lines, else the smoke scope when `touched` changes the setup,
 * else none. `touched` is every file the PR changes, deletions included.
 */
export async function prScope({
  changed,
  removed,
  touched,
  mutate,
  settings,
  io,
  baseline = null,
  root = '',
}: {
  changed: string[];
  removed: string[];
  touched: string[];
  mutate: string[];
  settings: Settings;
  io: ScopeIo;
  /** main's incremental results, when there are any */
  baseline?: Report | null;
  root?: string;
}): Promise<PrScope> {
  // The smoke run shows a broken Stryker setup. Otherwise Stryker's steps are skipped and the
  // required check still reports. A smoke run on every PR held up bots' PRs.
  const { ids, files: tests } =
    baseline && settings.testSubjects
      ? weakened(baseline, [...changed, ...removed], root, { api: null, ...io }, (file) =>
          imported(file, io.now(file) ?? '', io.exists),
        )
      : { ids: new Set<string>(), files: [] };
  const all = baseline
    ? caughtBy(baseline, ids, root, io.diff ?? (() => null)).filter((c) => inMutateScope(c.file, mutate))
    : [];
  const caught = budgeted(all, root);
  if (caught.length < all.length) {
    console.log(
      `::warning::The changed tests caught ${all.length} mutants on main: too many for one job, so ${caught.length} are checked.`,
    );
  }
  const recheck = tests.length > 0 ? { recheck: { tests, caught } } : {};
  const entries = await scopeEntries(changed, { ...settings, mutate }, io, removed, caught);
  if (entries.length > 0) return { entries, reason: 'changed', ...recheck };
  if (settings.smoke.length > 0 && wiringChanged(touched, wiringGlobs(settings))) {
    return { entries: [...settings.smoke], reason: 'smoke', ...recheck };
  }
  return { entries: [], reason: 'none', ...recheck };
}

export type Prettier = {
  getFileInfo: (
    file: string,
    options: { ignorePath: string },
  ) => Promise<{ ignored: boolean; inferredParser: string | null }>;
  resolveConfig: (file: string) => Promise<Record<string, unknown> | null>;
  format: (text: string, options: Record<string, unknown>) => Promise<string>;
};

/**
 * The app's Prettier, or null when it isn't installed (or isn't Prettier).
 */
export async function loadPrettier(root: string): Promise<Prettier | null> {
  // Only the app's own: NODE_PATH or a global folder could give
  // Node a version the app doesn't format with.
  if (!existsSync(path.join(root, 'node_modules', 'prettier', 'package.json'))) return null;
  let mod: unknown;
  try {
    mod = await importFromApp('prettier', root);
  } catch {
    return null;
  }
  for (const candidate of [mod, (mod as { default?: unknown }).default]) {
    const p = candidate as Partial<Prettier> | undefined;
    if (typeof p?.format === 'function' && typeof p.getFileInfo === 'function') {
      return p as Prettier;
    }
  }
  return null;
}

/**
 * Prettier's output for `text` as the file at `file` under `root`, with the app's config. Null when
 * it ignores the file or has no parser. Throws when the text won't parse (formatOnly counts that as
 * changed).
 */
export function prettierFormat(prettier: Prettier | null, root: string): ScopeIo['format'] {
  return async (text, file) => {
    if (prettier === null) return null;
    const abs = path.join(root, file);
    const info = await prettier.getFileInfo(abs, {
      ignorePath: path.join(root, '.prettierignore'),
    });
    if (info.ignored || !info.inferredParser) return null;
    const options = (await prettier.resolveConfig(abs)) ?? {};
    return prettier.format(text, { ...options, filepath: abs });
  };
}

/**
 * Runs git in `root`, its stderr kept (a missing file's `cat-file -e` is an
 * answer, not an error to show).
 */
export function gitIn(root: string) {
  return (...args: string[]) =>
    execFileSync('git', args, {
      cwd: root,
      encoding: 'utf8',
      maxBuffer: 256 * 1024 * 1024,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
}

/**
 * The PR's files and readers over git: what changed between the merge base of `baseRef` and HEAD,
 * with both versions.
 */
export function gitScope(root: string, baseRef: string, prettier: Prettier | null) {
  const git = gitIn(root);
  const base = git('merge-base', baseRef, 'HEAD').trim();
  const names = (...filter: string[]) =>
    git('diff', '--name-only', '-z', ...filter, base, 'HEAD')
      .split('\0')
      .filter(Boolean);
  const show = (rev: string, file: string) => {
    try {
      return git('show', `${rev}:${file}`);
    } catch {
      return null;
    }
  };
  // Without TypeScript, as before the install, a script counts as changed: that only over-counts.
  const api = typescriptFor(root);
  const io: ScopeIo = {
    api,
    sameCode: (file) => {
      const [was, is] = [show(base, file), show('HEAD', file)];
      if (was === null || is === null) return false;
      return commentOnly(api, file, was, is);
    },
    before: (file) => show(base, file),
    now: (file) => show('HEAD', file),
    format: prettierFormat(prettier, root),
    exists: (file) => existsSync(path.join(root, file)),
    diff: (file, before) => {
      try {
        const old = execFileSync('git', ['hash-object', '-w', '--stdin'], {
          cwd: root,
          encoding: 'utf8',
          input: before,
        });
        return git('diff', '-U0', '--no-ext-diff', '--no-color', old.trim(), git('rev-parse', `HEAD:${file}`).trim());
      } catch {
        return null;
      }
    },
    ranges: (file) => {
      try {
        git('cat-file', '-e', `${base}:${file}`);
      } catch {
        return null;
      }
      return addedRanges(git('diff', '-U0', '--no-ext-diff', '--no-color', base, 'HEAD', '--', file));
    },
  };
  // --diff-filter=d: --mutate must not get a removed file. But removing
  // a setup file (a patch) still changes the setup.
  const changed = names('--diff-filter=d');
  // A moved test is not removed, unless edited beyond its relative paths. Git's own rename
  // score misses a short one, hence --no-renames.
  const added = names('--no-renames', '--diff-filter=A').filter((f) => TEST_FILE.test(f));
  const moved = new Set(added.map((f) => withoutPaths(git('show', `HEAD:${f}`))));
  const removed = names('--no-renames', '--diff-filter=D').filter(
    (f) => !TEST_FILE.test(f) || !moved.has(withoutPaths(git('show', `${base}:${f}`))),
  );
  return { changed, removed, touched: names(), io };
}

/**
 * The PR scope for the app at `root` against `baseRef`.
 */
export async function scopeFor(root: string, baseRef: string): Promise<PrScope> {
  const settings = readSettings(root);
  const { mutate } = readStrykerConfig(settings, root);
  const prettier = settings.formatCheck ? await loadPrettier(root) : null;
  const { changed, removed, touched, io } = gitScope(root, baseRef, prettier);
  // main's results run to hundreds of megabytes of JSON parsed: read only when tests may have changed.
  const tested = [...changed, ...removed].some((file) => TEST_FILE.test(file) || SUPPORT.test(file));
  const baseline = tested ? parseReport(readText(path.join(root, BASELINE))) : null;
  return prScope({ changed, removed, touched, mutate, settings, io, baseline, root });
}

const MESSAGES = {
  changed: 'Mutating the changed lines:',
  smoke: "No mutable lines changed, but Stryker's setup did: running the smoke scope:",
  none: 'No mutable lines and nothing in the Stryker setup changed: Stryker is skipped.',
};

/**
 * The command line: `<base ref>`. Returns the exit code.
 */
export async function main(args: string[], root: string = appRoot()) {
  const [baseRef] = args;
  if (!baseRef) {
    console.error('Usage: scope.ts <base ref>');
    return 2;
  }
  const { entries, reason, recheck } = await scopeFor(root, baseRef);
  console.log([MESSAGES[reason], ...entries].join('\n'));
  if (!existsSync(path.join(root, BASELINE))) {
    console.log("No mutation results from main: a changed test mutates only the source it's named for.");
  }
  // Written each time: the pass before the install counts more, and caught.ts must not read its list.
  mkdirSync(path.join(root, path.dirname(EXPECTED)), { recursive: true });
  writeFileSync(path.join(root, EXPECTED), JSON.stringify(recheck?.caught ?? []));
  if (recheck) {
    console.log(`The changed tests caught ${recheck.caught.length} mutants on main: those lines are mutated too.`);
    setOutput('retest', recheck.tests.join(','));
  }
  setOutput('run', String(entries.length > 0));
  setOutput('mutate', entries.join(','));
  setOutput('reason', reason);
  return 0;
}

if (isMain(import.meta.url)) {
  process.exitCode = await main(process.argv.slice(2));
}
