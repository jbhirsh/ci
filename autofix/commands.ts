// Checks each validation command in an app's `autofix` settings can run there,
// so lists don't rot (selftest.ts). They mirror the CI steps, so autofix never
// pushes what CI rejects.
//
// Each entry starts with a backticked command (npm scripts, npx, make, git or
// test), or `the "<step>" step of` a workflow file. A note for the fixer may
// follow.

import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { must } from '../lib/must.ts';

/** What an app can run, as the checks read it. */
export type AppFacts = {
  /** package.json's scripts */
  scripts: Set<string>;
  /** the bins its locked packages install */
  bins: Set<string>;
  /** its Makefile's targets */
  makeTargets: Set<string>;
  /** a repo file's text, or null */
  read: (file: string) => string | null;
};

function readOrNull(file: string): string | null {
  try {
    return readFileSync(file, 'utf8');
  } catch {
    return null;
  }
}

/** The commands `npx` finds: the lockfile's, or without one what is installed. */
function binsOf(root: string, lock: string | null): Set<string> {
  if (lock === null) {
    try {
      return new Set(readdirSync(path.join(root, 'node_modules', '.bin')));
    } catch {
      // Neither: no bins to know of.
      return new Set();
    }
  }
  const parsed = JSON.parse(lock) as {
    packages?: Record<string, { bin?: Record<string, string> | string; name?: string }>;
  };
  const bins: Set<string> = new Set();
  for (const [where, entry] of Object.entries(parsed.packages ?? {})) {
    if (typeof entry.bin === 'string') bins.add(entry.name ?? where.replace(/^.*node_modules\//, ''));
    else for (const name of Object.keys(entry.bin ?? {})) bins.add(name);
  }
  return bins;
}

/**
 * Reads an app checkout's scripts, bins and make targets.
 */
export function appFacts(root: string): AppFacts {
  const read = (file: string) => readOrNull(path.join(root, file));
  const pkg: unknown = JSON.parse(read('package.json') ?? '{}');
  const scripts = new Set(Object.keys((pkg as { scripts?: Record<string, string> }).scripts ?? {}));
  const bins = binsOf(root, read('package-lock.json'));
  const makefile = read('Makefile') ?? '';
  const makeTargets = new Set([...makefile.matchAll(/^([A-Za-z0-9_.-]+)\s*:(?!=)/gm)].map((match) => must(match[1])));
  return { scripts, bins, makeTargets, read };
}

/** Why `npm` with these words can't run in the app, or null. */
function npmProblem([sub = '', script = '']: string[], facts: AppFacts): string | null {
  if (sub === 'ci' || sub === 'audit') return null;
  if (sub === 'test') return facts.scripts.has('test') ? null : 'package.json has no "test" script';
  if (sub === 'run' || sub === 'run-script') {
    return facts.scripts.has(script) ? null : `package.json has no "${script}" script`;
  }
  return `"npm ${sub}" isn't one of npm run, npm test, npm ci or npm audit`;
}

/**
 * Why one part of a command can't run in the app, or null when it can.
 *
 * @param part one `&&`-joined part, e.g. `npm run lint`
 * @param facts
 */
export function commandProblem(part: string, facts: AppFacts): string | null {
  const words = part.trim().split(/\s+/);
  const [tool = '', ...rest] = words;
  const args = rest.filter((word) => !word.startsWith('-'));
  if (tool === 'git' || tool === 'test') return null;
  if (tool === 'npm') return npmProblem(args, facts);
  if (tool === 'npx') {
    const [name = ''] = args;
    if (/^(@[^/@\s]+\/)?[^/@\s]+@\S+$/.test(name)) return null;
    return facts.bins.has(name) ? null : `no package in the lockfile installs "${name}" for npx`;
  }
  if (tool === 'make') {
    const [target = ''] = args;
    return facts.makeTargets.has(target) ? null : `the Makefile has no "${target}" target`;
  }
  return `"${tool}" isn't a command autofix knows (npm, npx, make, git, test)`;
}

function escape(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Why a validation entry names something the app can't run, or null.
 *
 * @param entry one item of `ciFixChecks` / `reviewFixChecks`
 * @param facts
 */
export function entryProblem(entry: string, facts: AppFacts): string | null {
  const step = /^the "([^"]+)" step of `([^`]+)`/.exec(entry);
  if (step) {
    const [, name, file] = step;
    const text = facts.read(must(file));
    if (text === null) return `${file} doesn't exist`;
    const line = new RegExp(`^\\s*-?\\s*name:\\s*(["']?)${escape(must(name))}\\1\\s*(#.*)?$`, 'm');
    return line.test(text) ? null : `${file} has no step named "${name}"`;
  }
  const command = /^`([^`]+)`/.exec(entry);
  if (!command) {
    return 'an entry must start with a command in backticks or the "<step>" step of `<workflow>`';
  }
  for (const part of must(command[1]).split('&&')) {
    const problem = commandProblem(part, facts);
    if (problem) return problem;
  }
  return null;
}
