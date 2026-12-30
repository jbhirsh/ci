// Finds each test's file, line, snippet and the commits that changed it, for
// job-summary's report. A result changed by editing a test isn't flakiness
// (trends.ts). Anything
// not found is left out, never an error.

import { execFileSync } from 'node:child_process';
import type { TestCase } from './junit.ts';
import { must } from '../lib/must.ts';

export type Git = (args: string[]) => string;

/** How many lines a snippet shows at most. */
export const SNIPPET_LINES = 16;

/**
 * Git, from the checkout, or throwing when it fails.
 */
export function realGit(args: string[]): string {
  return execFileSync('git', args, {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
    timeout: 20_000,
    maxBuffer: 64 * 1024 * 1024,
  });
}

/**
 * The repository's files as git tracks them, or none outside a checkout.
 */
export function trackedFiles(git: Git): string[] {
  try {
    return git(['ls-files']).split('\n').filter(Boolean);
  } catch {
    return [];
  }
}

/**
 * A test's tracked file: Maestro's file attribute, Vitest's suite, or a path ending in Playwright's.
 *
 * @param test
 * @param files tracked files
 * @returns '' when none matches
 */
export function testPath(test: Pick<TestCase, 'suite' | 'source'>, files: string[]): string {
  const known = new Set(files);
  for (const candidate of [test.source, test.suite]) {
    const clean = candidate.replace(/^\.\//, '');
    if (known.has(clean)) return clean;
    const ending = files.filter((f) => f.endsWith(`/${clean}`));
    if (ending.length === 1) return must(ending[0]);
  }
  return '';
}

/**
 * The line a test starts on: its title's string, or 1 for a Maestro flow.
 *
 * @param lines the file's
 * @param title
 */
export function testLine(lines: string[], title: string) {
  if (!title) return 1;
  const quoted = ["'", '"', '`'].map((q) => `${q}${title}${q}`);
  const at = lines.findIndex((l) => quoted.some((q) => l.includes(q)));
  return Math.max(1, at + 1);
}

/** The line a failure's stack names in the test file, or 0. */
export function failureLine(detail: string, path: string) {
  const base = path.split('/').pop() ?? '';
  if (!base) return 0;
  const escaped = base.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const m = detail.match(new RegExp(`${escaped}:(\\d+)`));
  return m ? Number(m[1]) : 0;
}

/**
 * A snippet from the test's start, or around the failure, at most SNIPPET_LINES.
 * It ends at the closing line.
 *
 * @param lines the file's
 * @param start the test's first line
 * @param hit the failure's line, or 0
 * @returns number, text, whether failing
 */
export function snippet(lines: string[], start: number, hit: number): [number, string, boolean][] {
  let from = start;
  if (hit && (hit < start || hit >= start + SNIPPET_LINES)) from = Math.max(1, hit - 8);
  const indent = (l: string) => l.length - l.trimStart().length;
  const base = indent(lines[from - 1] ?? '');
  const out: [number, string, boolean][] = [];
  for (let n = from; n <= lines.length && out.length < SNIPPET_LINES; n++) {
    const line = must(lines[n - 1]);
    out.push([n, line, n === hit]);
    const closes = n > from && indent(line) <= base && /^\s*[)}\]]/.test(line);
    if (closes && (!hit || n >= hit)) break;
  }
  return out;
}

/** Where a test is, and its snippet when it's worth one. */
export type Located = {
  /** '' when not found */
  path: string;
  line: number;
  code: [number, string, boolean][] | null;
};

/**
 * Finds each test: its path and line, and a snippet for the ones `wanted`
 * names. Each file is read once.
 *
 * @param tests
 * @param wanted the names of the tests to show code for
 * @param files tracked files
 * @param read
 * @returns by test name
 */
export function locate(
  tests: (TestCase & { title: string })[],
  wanted: Set<string>,
  files: string[],
  read: (path: string) => string,
): Map<string, Located> {
  const cache: Map<string, string[]> = new Map();
  const linesOf = (path: string) => {
    let lines = cache.get(path);
    if (!lines) {
      try {
        lines = read(path).split('\n');
      } catch {
        lines = [];
      }
      cache.set(path, lines);
    }
    return lines;
  };
  const found: Map<string, Located> = new Map();
  for (const t of tests) {
    const path = testPath(t, files);
    if (!path) {
      found.set(t.name, { path: '', line: 1, code: null });
      continue;
    }
    const lines = linesOf(path);
    const flow = /\.ya?ml$/.test(path);
    const line = flow ? 1 : testLine(lines, t.title);
    const code = wanted.has(t.name) ? snippet(lines, line, failureLine(t.detail, path)) : null;
    found.set(t.name, { path, line, code: code?.length ? code : null });
  }
  return found;
}

/**
 * Files each run's commit changed since the previous on its branch, oldest first; null if unknown. Branches aren't
 * diffed together. Missing commits are fetched shallowly; nothing after `until`.
 *
 * @param runs oldest first, this run last
 * @param git
 * @param until milliseconds
 * @param clock
 */
export function changedFiles(
  runs: { sha: string; branch: string }[],
  git: Git,
  until: number = Infinity,
  clock: () => number = Date.now,
): (Set<string> | null)[] {
  const attempt = (args: string[]) => {
    try {
      git(args);
      return true;
    } catch {
      return false;
    }
  };
  const present = (sha: string) => attempt(['cat-file', '-e', `${sha}^{commit}`]);
  const before = runs.map((r, i) => {
    for (let j = i - 1; j >= 0; j--) if (must(runs[j]).branch === r.branch) return must(runs[j]).sha;
    return '';
  });
  const wanted = [...new Set(runs.flatMap((r, i) => (before[i] ? [before[i], r.sha] : [])))].filter(Boolean);
  const have = new Set(wanted.filter(present));
  const missing = wanted.filter((sha) => !have.has(sha));
  if (missing.length && clock() < until) {
    attempt(['fetch', '--no-tags', '--depth=1', 'origin', ...missing]);
    for (const sha of missing) if (present(sha)) have.add(sha);
  }
  return runs.map((r, i) => {
    const from = before[i];
    if (!from || !r.sha) return null;
    if (from === r.sha) return new Set();
    if (!have.has(from) || !have.has(r.sha) || clock() >= until) return null;
    try {
      return new Set(git(['diff', '--name-only', from, r.sha]).split('\n').filter(Boolean));
    } catch {
      return null;
    }
  });
}
