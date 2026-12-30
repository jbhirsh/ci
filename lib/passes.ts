// Passes of local checks, recorded by content, so the git hooks and the push preflight don't repeat
// them. A key covers the working tree, ignored `.env` files, the install and the Node version. Only
// a pass is recorded, and only when nothing changed while it ran.
//
// A git hook runs `passes.ts run <command> <args…>`, or `passes.ts related <files…>` for Vitest.

import { execFileSync, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { isMain } from './entry.ts';
import { must } from './must.ts';

/** `process.env` without what a git hook sets to point git at its own index. */
function cleanEnv(extra: NodeJS.ProcessEnv = {}): NodeJS.ProcessEnv {
  const env = { ...process.env };
  for (const name of ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE', 'GIT_PREFIX', 'GIT_COMMON_DIR'])
    Reflect.deleteProperty(env, name);
  return { ...env, ...extra };
}

// Functions, not constants: a mutation run can't switch on a mutant in what a module sets up once.
function git(root: string, args: string[], extra?: NodeJS.ProcessEnv) {
  return execFileSync('git', args, {
    cwd: root,
    env: cleanEnv(extra),
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'ignore'],
    maxBuffer: 64 << 20,
  }).trim();
}

/** The files of `root` itself that Vite and Vitest load though git ignores them. */
function envFiles(root: string) {
  return readdirSync(root)
    .filter((f) => /^\.env|\.local$/.test(f) && statSync(path.join(root, f)).isFile())
    .sort();
}

/**
 * A name for exactly what a check of `root` reads, or null when it can't be told.
 *
 * @param root the checkout
 */
export function contentKey(root: string): string | null {
  const scratch = mkdtempSync(path.join(tmpdir(), 'passes-'));
  try {
    // A file marked assume-unchanged or skip-worktree may differ from what git says of it.
    if (
      git(root, ['ls-files', '-v'])
        .split('\n')
        .some((l) => l !== '' && !l.startsWith('H '))
    )
      return null;
    // Written by every install, so a reinstall that changes nothing else (a patch) counts too.
    const lock = path.join(root, 'node_modules', '.package-lock.json');
    // An index of its own, read from HEAD with no file times, so `add` hashes every file. A copy of
    // the real index would miss a rewrite in the same second.
    const index = { GIT_INDEX_FILE: path.join(scratch, 'index') };
    git(root, ['read-tree', 'HEAD'], index);
    git(root, ['add', '-A'], index);
    // A repository inside this one is listed by its commit, not by its files.
    if (/^160000 /m.test(git(root, ['ls-files', '-s'], index))) return null;
    const hash = createHash('sha256')
      .update(`${git(root, ['write-tree'], index)}\0${process.version}\0${statSync(lock).mtimeMs}\0`)
      .update(readFileSync(lock));
    for (const file of envFiles(root)) hash.update(`\0${file}\0`).update(readFileSync(path.join(root, file)));
    return hash.digest('hex');
  } catch {
    return null;
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}

/** A check: the command line, and for the related tests the files they were picked from. */
export type Check = { command: string[]; files?: string[] };

export type Passes = {
  /** the content's name now, or null */
  key: () => string | null;
  /** whether `check` passed on this content */
  passed: (key: string, check: Check) => boolean;
  record: (key: string, check: Check) => void;
};

/**
 * The passes of one checkout, kept in its git directory (shared by its worktrees, never pushed).
 *
 * @param root
 */
export function passes(root: string): Passes {
  const file = (key: string, check: Check) => {
    const dir = path.resolve(root, git(root, ['rev-parse', '--git-common-dir']), 'ci-passes');
    // The program's own name, not where it is: `npx vitest` and node_modules/.bin/vitest are one.
    const [program, ...args] = check.command;
    const name = createHash('sha256')
      .update(JSON.stringify([key, path.basename(must(program)), args]))
      .digest('hex');
    return path.join(dir, `${name}.json`);
  };
  /** The file sets recorded for a check, [[]] for one with no files. */
  const sets = (at: string): string[][] => {
    try {
      return JSON.parse(readFileSync(at, 'utf8')) as string[][];
    } catch {
      return [];
    }
  };
  return {
    key: () => contentKey(root),
    passed: (key, check) => {
      try {
        const wanted = check.files ?? [];
        return sets(file(key, check)).some((set) => wanted.every((f) => set.includes(f)));
      } catch {
        return false;
      }
    },
    record: (key, check) => {
      try {
        const at = file(key, check);
        mkdirSync(path.dirname(at), { recursive: true });
        writeFileSync(at, JSON.stringify([...sets(at), check.files ?? []]));
      } catch {
        // Not recorded, so it runs again.
      }
    },
  };
}

/** Vitest over the tests that import the files that follow. */
export const RELATED = ['vitest', 'related', '--run', '--passWithNoTests'];

/** Runs a program, passing on a signal that stops this one, and resolves to its exit code. */
function start(program: string, args: string[], cwd: string): Promise<number> {
  return new Promise((resolve) => {
    const child = spawn(program, args, { cwd, stdio: 'inherit' });
    const stop = (signal: NodeJS.Signals) => void child.kill(signal);
    const signals: NodeJS.Signals[] = ['SIGINT', 'SIGTERM', 'SIGHUP'];
    for (const signal of signals) process.on(signal, stop);
    const done = (code: number) => {
      for (const signal of signals) process.off(signal, stop);
      resolve(code);
    };
    child.on('error', (error) => {
      console.error(error.message);
      done(1);
    });
    child.on('exit', (code) => done(code ?? 1));
  });
}

/**
 * The command line's arguments, run unless the check passed. Returns the exit code.
 *
 * @param argv `run <command> <args…>` or `related <files…>`
 * @param root
 */
export async function main(argv: string[], root: string = process.cwd()): Promise<number> {
  const [mode, ...rest] = argv;
  if ((mode !== 'run' && mode !== 'related') || rest.length === 0) {
    console.error('Usage: passes.ts run <command> <args…> | passes.ts related <files…>');
    return 2;
  }
  const check: Check = mode === 'run' ? { command: rest } : { command: RELATED, files: rest };
  const store = passes(root);
  const before = store.key();
  const label = check.command.join(' ');
  if (before !== null && store.passed(before, check)) {
    console.log(`✔ already passed on exactly this content: ${label}`);
    return 0;
  }
  const [program, ...args] =
    mode === 'run' ? rest : [path.join(root, 'node_modules', '.bin', 'vitest'), ...RELATED.slice(1), ...rest];
  const status = await start(must(program), args, root);
  if (status === 0 && before !== null && store.key() === before) store.record(before, check);
  return status;
}

if (isMain(import.meta.url)) process.exitCode = await main(process.argv.slice(2));
