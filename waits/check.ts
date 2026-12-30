// Fails a PR whose changed lines wait on the clock (ci#58). The rule and the allowed waits are in
// claude-rules/CLAUDE.md, under CI.
//
//     node waits/check.ts          the PR's changed lines: GH_TOKEN, PR_NUMBER, GITHUB_REPOSITORY
//     node waits/check.ts --all    every tracked file of the checkout
//
// Scanned: CI and tooling code, tests and workflows. An app's own runtime code (src/, api/ and the
// like) may use timers. A pattern can't see a polling loop or a settle that runs to its limit:
// Claude Review looks for those.

import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { appRoot } from '../lib/app.ts';
import { isMain } from '../lib/entry.ts';
import { must } from '../lib/must.ts';

export type Finding = { file: string; line: number; message: string };
/** One line to scan, by its number in the file. A `context` line is one the PR left as it was. */
export type Line = { number: number; text: string; context?: true };

const RUNTIME = /^(src|api|shared|modules|public)\//;
const TEST = /(^|\/)__tests__\/|\.test\.[a-z]+$/;
/** This check's own patterns and fixtures, and the one helper that may sleep: a GIF's hold. */
const OWN = /^(waits\/|gif\/hold\.ts$)/;
/** The one poll the owner decided to keep, on her Mac and never in CI (ci#293). */
const DECIDED = /^local-review\/local-review\.sh$/;

type Rule = {
  pattern: RegExp;
  message: string;
  /** a match this says is fine, given its line up to the match */
  unless?: (before: string) => boolean;
};

const HOLD = 'Wait for the end state instead. In a GIF scenario, hold the frame with gif.hold(ms).';
const EVENT = 'Wait for the event or condition, or fail at once and name what is missing.';
const RETRY = 'A flaky test is a bug: fix it, and set retries to 0.';

const SCRIPT: Rule[] = [
  { pattern: /\bwaitForTimeout\s*\((?!\s*0\s*\))/g, message: `waitForTimeout is a fixed wait. ${HOLD}` },
  // A promise that a timer resolves. A timer that only rejects or ends a hang has another shape.
  {
    pattern: new RegExp(
      // `new Promise((r) =>` or `new Promise(function (r) {`, then `setTimeout(r, ms)` or `setTimeout(() => r(), ms)`.
      String.raw`new Promise(?:<[^>]*>)?\s*\(\s*(?:async\s*)?(?:function\s*)?(?:\(\s*)?(\w+)(?:\s*,\s*\w+)*\s*(?:\)\s*)?(?:=>\s*)?(?:\{\s*)?` +
        String.raw`(?:(?:window|globalThis)\.)?setTimeout\s*\(\s*(?:\1|\(\)\s*=>\s*\1\(\))\s*,(?!\s*0\s*[),])\s*[\w.$]*`,
      'g',
    ),
    message: `a promise sleep is a fixed wait. ${EVENT}`,
  },
  { pattern: /\bAtomics\.wait\s*\(/g, message: `Atomics.wait is a fixed wait. ${EVENT}` },
  { pattern: /\bretries\s*:[^,}\n]*\b[1-9]/g, message: `retries above 0. ${RETRY}` },
];
/** Not read in tests, which import it to mock it. */
const TIMERS: Rule = {
  pattern: /from\s+['"](?:node:)?timers\/promises['"]/g,
  message: `timers/promises sleeps on the clock. ${EVENT}`,
};
const SHELL: Rule[] = [
  {
    pattern: /(?<![\w./-])(?:\/bin\/)?sleep\s+(?=["'$\d.])/g,
    message: `sleep is a fixed wait. ${EVENT}`,
    // A step's name may say sleep.
    unless: (before) => before.includes('name:'),
  },
  { pattern: /--retries[= ]["']?[1-9]/g, message: `retries above 0. ${RETRY}` },
];
const SWIFT: Rule[] = [
  { pattern: /\b(?:u?sleep\s*\(|Thread\.sleep\b)/g, message: `a thread sleep is a fixed wait. ${EVENT}` },
];

/** The rules that read this file, or none. */
export function rulesFor(file: string): Rule[] {
  if (OWN.test(file) || DECIDED.test(file) || (RUNTIME.test(file) && !TEST.test(file))) return [];
  if (/(^|\/)node_modules\//.test(file)) return [];
  if (/\.[cm]?[jt]sx?$/.test(file)) return TEST.test(file) ? SCRIPT : [...SCRIPT, TIMERS];
  if (/\.sh$|\.ya?ml$/.test(file)) return SHELL;
  if (/\.swift$/.test(file)) return SWIFT;
  return [];
}

/**
 * A sampler's loop on one line: it measures on a period and nothing waits for it. A loop that can
 * leave is a poll.
 */
const SAMPLER = /\bwhile\s+(?::|true)\s*;(?!.*\b(?:break|exit|return)\b)/;

/**
 * The line without its comments, by the file's kind. JS starts a private member with `#`, and shell a case
 * arm with `*`. At a line's end, a URL stays.
 */
export function code(file: string, line: string): string {
  const shell = rulesFor(file) === SHELL;
  const comment = shell ? /^\s*#/ : /^\s*(?:\/\/|\/\*|\*)/;
  if (comment.test(line) || SAMPLER.test(line)) return '';
  if (shell) return line.replace(/\s#\s.*/, '');
  return line.replace(/\/\*.*?\*\//g, '').replace(/\s\/\/.*/, '');
}

/**
 * The findings in some lines of a file. Neighbouring lines are read together, so a sleep broken over
 * two lines is still one. It counts when any of its lines is the PR's own.
 */
export function scan(file: string, lines: Line[]): Finding[] {
  const rules = rulesFor(file);
  const found: Finding[] = [];
  let run: Line[] = [];
  const read = () => {
    const text = run.map((l) => code(file, l.text)).join('\n');
    for (const { pattern, message, unless } of rules) {
      for (const match of text.matchAll(pattern)) {
        if (unless?.(text.slice(text.lastIndexOf('\n', match.index - 1) + 1, match.index))) continue;
        const at = text.slice(0, match.index).split('\n').length - 1;
        const spanned = run.slice(at, at + match[0].split('\n').length);
        if (spanned.some((l) => !l.context)) found.push({ file, line: must(run[at]).number, message });
      }
    }
    run = [];
  };
  for (const line of lines) {
    if (run.length > 0 && line.number !== must(run.at(-1)).number + 1) read();
    run.push(line);
  }
  read();
  return found;
}

/** The new file's lines in a unified diff's patch: those it adds, and the context round them. */
export function patched(patch: string): Line[] {
  const lines: Line[] = [];
  let number = 0;
  for (const text of patch.split('\n')) {
    const hunk = /^@@ -\S+ \+(\d+)/.exec(text);
    if (hunk) number = Number(hunk[1]);
    else if (text.startsWith('+')) lines.push({ number: number++, text: text.slice(1) });
    else if (text.startsWith(' ')) lines.push({ number: number++, text: text.slice(1), context: true });
  }
  return lines;
}

const numbered = (text: string): Line[] => text.split('\n').map((line, i) => ({ number: i + 1, text: line }));

/** A file of the PR, as GitHub's API lists it. */
export type Changed = { filename: string; status: string; changes?: number; patch?: string };

/**
 * The findings on a PR's added lines. GitHub leaves out a large file's patch; that file is read
 * whole from the checkout.
 */
export function changedFindings(files: Changed[], read: (file: string) => string): Finding[] {
  return files.flatMap((f) => {
    if (f.status === 'removed' || rulesFor(f.filename).length === 0) return [];
    if (f.patch !== undefined) return scan(f.filename, patched(f.patch));
    // A pure rename has no patch either: GitHub counts it as no change.
    return f.changes === 0 ? [] : scan(f.filename, numbered(read(f.filename)));
  });
}

/** The findings in every tracked file of the checkout at `root`. */
export function treeFindings(root: string): Finding[] {
  const listed = execFileSync('git', ['-C', root, 'ls-files', '-z'], { encoding: 'utf8', maxBuffer: 1 << 26 });
  return listed
    .split('\0')
    .filter((file) => rulesFor(file).length > 0)
    .flatMap((file) => scan(file, numbered(readFileSync(path.join(root, file), 'utf8'))));
}

/** The GitHub annotation for a finding. */
export const annotation = (f: Finding) => `::error file=${f.file},line=${f.line},title=Fixed wait::${f.message}`;

const ghApi = (route: string): unknown =>
  JSON.parse(execFileSync('gh', ['api', route], { encoding: 'utf8', maxBuffer: 1 << 28 }));

/** Every file of the PR, a page at a time. */
export function prFiles(repo: string, pr: string, api: (route: string) => unknown = ghApi): Changed[] {
  const files: Changed[] = [];
  for (let page = 1; ; page++) {
    const batch = api(`repos/${repo}/pulls/${pr}/files?per_page=100&page=${page}`) as Changed[];
    files.push(...batch);
    if (batch.length < 100) return files;
  }
}

/** Runs the check and returns the exit code. */
export function cli(
  argv: string[],
  env: NodeJS.ProcessEnv = process.env,
  log: (line: string) => void = console.log,
  api: (route: string) => unknown = ghApi,
): number {
  const root = appRoot();
  let found: Finding[];
  if (argv.includes('--all')) found = treeFindings(root);
  else {
    const { GITHUB_REPOSITORY: repo, PR_NUMBER: pr } = env;
    if (!repo || !pr) {
      log('waits: set GITHUB_REPOSITORY and PR_NUMBER, or pass --all.');
      return 1;
    }
    found = changedFindings(prFiles(repo, pr, api), (file) => readFileSync(path.join(root, file), 'utf8'));
  }
  for (const f of found) log(annotation(f));
  log(`waits: ${found.length === 0 ? 'no fixed wait.' : `${found.length} fixed wait(s).`}`);
  return found.length === 0 ? 0 : 1;
}

if (isMain(import.meta.url)) {
  process.exitCode = cli(process.argv.slice(2));
}
