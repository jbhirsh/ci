// Picks a PR's Stryker `--mutate` entries: changed files (since merge base) the `mutate` globs
// select. Reading those globs keeps the PR scope from drifting from the sweep's.
//
//     node scope.ts <base ref>
//
// Run in the app's checkout, or APP_ROOT. Prints the entries, and writes the step outputs `run` (true/false),
// `mutate` (the entries comma-joined) and `reason` (changed, smoke or none). It lists what tests may
// no longer catch in reports/stryker-caught.json (caught.ts), and their files in the `retest` output. What
// survived there goes to reports/stryker-survived.json.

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
import { moved } from './moved.ts';
import { SCRIPT_FILE, SUBJECT_EXTENSIONS, named } from './named.ts';
import { inRanges, parseReport, parseScope, readText, relativeName } from './report.ts';
import { SURVIVED, survivorsIn } from './verdict.ts';
import { SUPPORT, recorded, weakened } from './weakened.ts';
import { readSettings, readStrykerConfig, wiringGlobs } from './settings.ts';
import type { Settings } from './settings.ts';
import type { Survivor } from './verdict.ts';
import type { LineRange, Report } from './report.ts';
import { isMain } from '../lib/entry.ts';
import { must } from '../lib/must.ts';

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

/** A test's name without `.test`, then without `.integration`, then without an infix too. */
function namesOf(name: string) {
  const plain = name.replace(/\.integration$/, '');
  return [name, plain, plain.replace(/\.[\w-]+$/, '')];
}

/**
 * The source files a changed file stands for: itself, or a test's subject.
 */
export function subjects(file: string, exists: (file: string) => boolean) {
  // `x.test.ts`, `x.cache.test.ts`, `x.integration.test.ts` and `__tests__/x.test.ts` cover
  // `x.ts`/`x.tsx`/`x.mjs`. The extensions may differ, as while a module is renamed from `.mjs` to `.ts`.
  // A word is stripped only when no source has the full name.
  if (!TEST_FILE.test(file)) return [file];
  const base = file.replace(TEST_FILE, '').replace(/(^|\/)__tests__\//, '$1');
  const sources = (b: string) =>
    SUBJECT_EXTENSIONS.map((extension) => b + extension).filter((c) => !TEST_FILE.test(c) && exists(c));
  return (
    namesOf(base)
      .map(sources)
      .find((found) => found.length > 0) ?? []
  );
}

// What a module's text loads: `from`, `import`, `require` and the runners' `importActual`, of a
// relative path. A type-only import loads nothing, and nor does `vi.mock`.
const TYPE_ONLY = /^[ \t]*(?:import|export)\s+type(?=\s)[^'";=]*\bfrom\s*['"][^'"]*['"]/gm;
const IMPORTED =
  /(?:\bfrom|\bimport|\b(?:require|requireActual|importActual)(?:<[^()]*>)?\s*\()\s*(?:\(\s*)?['"](\.{1,2}\/[^'"]+)['"]/g;

/**
 * The files a test at `test` loads by a relative path, as far as `exists` finds them.
 */
export function imported(test: string, text: string, exists: (file: string) => boolean) {
  const found = new Set<string>();
  for (const [, specifier] of text.replace(TYPE_ONLY, '').matchAll(IMPORTED)) {
    const to = path.posix.join(path.posix.dirname(test), must(specifier));
    const file = named(to).find(exists);
    if (file !== undefined && !TEST_FILE.test(file)) found.add(file);
  }
  return [...found];
}

/** A file's name without its folder, extension or `.test`, and again without an infix. */
function stems(file: string) {
  return namesOf(path.posix.basename(file).replace(TEST_FILE, '').replace(SCRIPT_FILE, ''));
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
  if (removed.some((f) => !TEST_FILE.test(f) && inMutateScope(f, mutate) && names.includes(must(stems(f)[0]))))
    return [];
  return inScope(imported(test, before(test) ?? '', exists));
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
    .filter((name) => must(name).startsWith(`${stem}-`))
    .map((name) => path.posix.join(path.posix.dirname(file), must(name)));
}

/** The files a test covers: its subjects, and the parts each of them passes on. */
export function tested(files: string[], read: ScopeIo['now']) {
  return files.flatMap((file) => [file, ...parts(file, read(file) ?? '')]);
}

/** What main's results say of a PR's tests, with none by default. */
export type Known = {
  /** whether they hold every test the PR changes in a test file, null when it changes none (weakened.ts) */
  recorded: (test: string) => boolean | null;
  /** the lines of a source file changed since that run, or null for all of it */
  since: (file: string) => LineRange[] | null;
};

/**
 * The --mutate entries for the changed files and the `removed` ones, each in-scope file once, in
 * the order first met. `changed` holds no deletion.
 */
export async function scopeEntries(
  changed: string[],
  { mutate, testSubjects, formatCheck }: { mutate: string[]; testSubjects: boolean; formatCheck: boolean },
  io: ScopeIo,
  { removed = [], caught = [], known = null }: { removed?: string[]; caught?: Caught[]; known?: Known | null } = {},
) {
  // A weakened test can spare any mutant its subject holds (`testSubjects`), or the parts that passes
  // on. Where main's results hold the test, `caught` has those, so only the lines changed since join
  // them. Else the subject is mutated whole.
  const lines: Map<string, LineRange[] | null> = new Map();
  const add = (file: string, ranges: LineRange[] | null) => {
    const held = lines.get(file);
    lines.set(file, held === null || ranges === null ? null : joined([...(held ?? []), ...ranges]));
  };
  const covered = (test: string, files: string[]) => {
    const held = known?.recorded(test);
    if (held === null) return;
    for (const file of files) add(file, held && known ? known.since(file) : null);
  };
  for (const file of changed) {
    const isTest = testSubjects && TEST_FILE.test(file);
    const files = isTest ? tested(subjects(file, io.exists), io.now) : [file];
    const inScope = files.filter((f) => inMutateScope(f, mutate));
    // Format-only (`formatCheck`) and comment-only changes are left out. New, ignored or unparsable
    // files stay, as does all before Prettier installs. So early runs over-count, and empty scopes
    // skip installing. Only candidates are formatted.
    if (inScope.length === 0 || io.sameCode?.(file) || (formatCheck && (await formatOnly(file, io)))) continue;
    if (isTest) covered(file, inScope);
    else add(file, io.ranges(file));
  }
  // A deleted test counts as a changed one: the tests left have to kill those mutants.
  if (testSubjects) {
    for (const test of removed.filter((f) => TEST_FILE.test(f))) {
      covered(
        test,
        tested(coveredBy(test, mutate, io, removed), io.now).filter((file) => inMutateScope(file, mutate)),
      );
    }
  }
  // What the changed tests caught on main (caught.ts), wherever its source is.
  for (const { file, lines: range } of caught) add(file, [range]);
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
    mutateEntries(file, ranges?.length ? [[must(ranges[0])[0], Math.max(...ranges.map((r) => r[1]))]] : ranges),
  );
}

export type PrScope = {
  entries: string[];
  reason: 'changed' | 'smoke' | 'none';
  /** with main's results, when tests may be weaker: their files, and what they caught there */
  recheck?: { tests: string[]; caught: Caught[] };
  /** in the files not mutated whole, what already survived on main */
  survived?: Survivor[];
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
  // A test moved as it was to another file spares no mutant.
  const kept = moved(
    [...changed, ...removed].filter((file) => TEST_FILE.test(file)),
    { api: null, ...io },
    (file) => inMutateScope(file, mutate),
  );
  const unkept = (files: string[]) => files.filter((file) => !kept.has(file));
  const [edited, gone] = [unkept(changed), unkept(removed)] as const;
  // The smoke run shows a broken Stryker setup. Otherwise Stryker's steps are skipped and the
  // required check still reports. A smoke run on every PR held up bots' PRs.
  const { ids, files: tests } =
    baseline && settings.testSubjects
      ? weakened(baseline, [...must(edited), ...gone], root, { api: null, ...io }, (file) =>
          imported(file, io.now(file) ?? '', io.exists),
        )
      : { ids: new Set<string>(), files: [] };
  const diff = io.diff ?? (() => null);
  const named = [
    ...must(edited)
      .filter((file) => TEST_FILE.test(file))
      .flatMap((test) => subjects(test, io.exists)),
    ...must(gone)
      .filter((file) => TEST_FILE.test(file))
      .flatMap((test) => coveredBy(test, mutate, io, must(gone))),
  ];
  const own = new Set(tested(named, io.now));
  const all = baseline ? caughtBy(baseline, ids, root, diff, own).filter((c) => inMutateScope(c.file, mutate)) : [];
  // What the tests' own files hold is all run, as when they are mutated whole.
  const [near, far] = [true, false].map((mine) => all.filter((c) => own.has(c.file) === mine));
  const sample = budgeted(must(far), root);
  if (sample.length < must(far).length) {
    console.log(
      `::warning::The changed tests caught ${must(far).length} mutants on main in other files: too many for one job, so ${sample.length} are checked.`,
    );
  }
  const caught = [...must(near), ...sample];
  const ran = new Map(
    Object.entries(baseline?.files ?? {}).map(([name, file]) => [relativeName(name, root), file.source]),
  );
  const known: Known | null = baseline && {
    recorded: (test) => recorded(baseline, test, root, { api: null, ...io }),
    since: (file) => {
      const source = ran.get(file);
      const changes = typeof source === 'string' ? diff(file, source) : null;
      return changes === null ? null : addedRanges(changes);
    },
  };
  const recheck = tests.length > 0 ? { recheck: { tests, caught } } : {};
  const entries = await scopeEntries(must(edited), { ...settings, mutate }, io, { removed: gone, caught, known });
  const survived = baseline
    ? survivorsIn(baseline, parseScope(entries, root), root, diff, (file) =>
        changed.includes(file) ? io.ranges(file) : [],
      )
    : [];
  if (entries.length > 0) return { entries, reason: 'changed', ...recheck, ...(survived.length > 0 && { survived }) };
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
  // Read once: finding what each test loads asks for the same files hundreds of times.
  const shown = new Map<string, string | null>();
  const show = (rev: string, file: string) => {
    const name = `${rev}:${file}`;
    let text = shown.get(name);
    if (text === undefined) {
      try {
        text = git('show', name);
      } catch {
        text = null;
      }
      shown.set(name, text);
    }
    return text;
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
  return { changed, removed: names('--no-renames', '--diff-filter=D'), touched: names(), io };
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
  const { entries, reason, recheck, survived } = await scopeFor(root, baseRef);
  console.log([MESSAGES[reason], ...entries].join('\n'));
  if (!existsSync(path.join(root, BASELINE))) {
    console.log("No mutation results from main: a changed test mutates only the source it's named for.");
  }
  // Written each time: the pass before the install counts more, and caught.ts must not read its list.
  mkdirSync(path.join(root, path.dirname(EXPECTED)), { recursive: true });
  writeFileSync(path.join(root, EXPECTED), JSON.stringify(recheck?.caught ?? []));
  writeFileSync(path.join(root, SURVIVED), JSON.stringify(survived ?? []));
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
