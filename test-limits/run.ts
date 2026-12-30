// Runs an app's Vitest tests and holds them to judge.ts's rules (ci#483). A slow test's file is
// timed again without coverage, one file at a time, up to TRIES times. A passing slow moment then
// fails nothing, nor does a failure in those tries. speed.ts stretches the limit on a slow runner.
//
//     node test-limits/run.ts                     # npm run test:coverage --
//     TEST_COMMAND='npx vitest run' node test-limits/run.ts
//
// TEST_COMMAND is split at spaces and run with no shell, so it takes no quotes. It has to end
// where Vitest's own flags can follow.

import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { summary } from '../lib/actions.ts';
import { isMain } from '../lib/entry.ts';
import { isTestFile, marksIn } from './exceptions.ts';
import { confirmed, HARD_LIMIT, judge, type Judged, LIMIT, type Verdict } from './judge.ts';
import type { Times } from './reporter.ts';
import { speedFactor } from './speed.ts';
import type { Start } from './starts.ts';
import { must } from '../lib/must.ts';

const REPORTER = fileURLToPath(new URL('reporter.ts', import.meta.url));
const STARTS = pathToFileURL(fileURLToPath(new URL('starts.ts', import.meta.url))).href;
const SLOWEST = 10;
/** How often a slow test is timed again before it fails. */
export const TRIES = 3;

type Run = { status: number; times: Times | null };
export type Runner = (command: readonly string[], cwd?: string) => Run;

const defaults = () =>
  ['default', ...(process.env.GITHUB_ACTIONS ? ['github-actions'] : [])].map((r) => `--reporter=${r}`);

/** The command again for `files` alone, without its reports, which the first run wrote. */
export function again(command: readonly string[], files: readonly string[]) {
  const kept = command.filter((arg) => !/^--(?:reporter|outputFile)\b/.test(arg));
  return [...kept, ...files, '--no-file-parallelism', '--coverage.enabled=false'];
}

/** Runs `command` with the reporter added, and reads back the times it wrote. */
export const runTimed: Runner = ([program, ...args], cwd) => {
  const dir = mkdtempSync(path.join(tmpdir(), 'test-limits-'));
  const out = path.join(dir, 'times.json');
  const starts = path.join(dir, 'starts.jsonl');
  try {
    // naming a reporter drops Vitest's own, and a failure would print nothing
    const shown = args.some((arg) => arg.startsWith('--reporter')) ? [] : defaults();
    const { status } = spawnSync(
      must(program),
      [...args, ...shown, '--includeTaskLocation', `--reporter=${REPORTER}`],
      {
        cwd,
        stdio: 'inherit',
        env: {
          ...process.env,
          TEST_TIMES: out,
          TEST_STARTS: starts,
          NODE_OPTIONS: `${process.env.NODE_OPTIONS ?? ''} --import=${STARTS}`.trim(),
        },
      },
    );
    const times = existsSync(out) ? (JSON.parse(readFileSync(out, 'utf8')) as Times) : null;
    if (times && existsSync(starts)) {
      const lines = readFileSync(starts, 'utf8').trim().split('\n');
      times.starts = lines.map((line) => JSON.parse(line) as Start);
    }
    return { status: status ?? 1, times };
  } finally {
    rmSync(dir, { recursive: true });
  }
};

// only a test file's comments reach the approval box
const marksOf = (file: string) => (isTestFile(file) ? marksIn(readFileSync(file, 'utf8')) : []);
const where = (file: string) => path.relative(process.cwd(), file);
const cell = (text: string) => text.replaceAll('|', '\\|').replace(/\s+/g, ' ');

function table(rows: { file: string; name: string; ms: number }[]) {
  return [
    '| Test | File | ms |',
    '| --- | --- | --- |',
    ...rows.map((t) => `| ${cell(t.name) || '(whole file)'} | \`${where(t.file)}\` | ${Math.round(t.ms)} |`),
  ].join('\n');
}

/** The job summary's account of the times. */
export function report(times: Times, verdict: Verdict, over: readonly Judged[]) {
  const slowest = [...times.tests].sort((a, b) => b.ms - a.ms).slice(0, SLOWEST);
  const sections: [string, { file: string; name: string; ms: number }[]][] = [
    ['Over the limit', [...over]],
    ['Within 20% of the limit', verdict.near],
    [`Setup over ${HARD_LIMIT} ms (not failed)`, verdict.slowHooks],
    ['Slowest', slowest],
  ];
  return [
    '### Test times',
    ...sections.filter(([, rows]) => rows.length > 0).map(([title, rows]) => `**${title}**\n\n${table(rows)}`),
  ].join('\n\n');
}

/** What a failing test prints. */
export function complaint(t: Judged) {
  const unit = (t.base ?? t.limit) === LIMIT;
  const fix =
    unit && t.ms <= HARD_LIMIT
      ? 'Make it faster, or add "// slow-test: <why>" above it.'
      : 'Make it faster. No comment excuses a test over 500 ms.';
  const why = unit && t.limit > LIMIT ? ` (${LIMIT} ms, stretched for this slow runner)` : '';
  return `${where(t.file)}:${t.line} ${t.name}\ntook ${Math.round(t.ms)} ms; the limit is ${t.limit} ms${why}.\n${fix}`;
}

export function main(
  command = process.env.TEST_COMMAND || 'npm run test:coverage --',
  run: Runner = runTimed,
  log: (text: string) => void = console.log,
  speed: () => number = () => speedFactor(undefined, log),
): number {
  const words = command.trim().split(/\s+/);
  const first = run(words);
  if (first.status !== 0) return first.status;
  if (!first.times || first.times.tests.length === 0) {
    log(`::error::test-limits: no test was timed. Does TEST_COMMAND pass its flags on to Vitest? (${command})`);
    return 1;
  }
  const verdict = judge(first.times, marksOf);
  let over = verdict.over;
  for (let attempt = 1; attempt <= TRIES && over.length > 0; attempt++) {
    // whole files: a test run without the ones before it can fail, as a snapshot of counted ids does
    const files = [...new Set(over.map((t) => where(t.file)))];
    log(`test-limits: timing ${over.length} slow tests again, by file (try ${attempt} of ${TRIES})`);
    // measured beside the run it judges, as a runner's speed can change
    const factor = speed();
    const next = run(again(words, files));
    // The first run decided what passes. A failure here fails no build by itself.
    if (next.status !== 0) {
      log(`::warning::test-limits: try ${attempt} failed. A test it did not pass keeps its earlier time.`);
    }
    // with no new times, the earlier ones stand
    if (next.times) over = confirmed(over, next.times.tests, factor);
  }
  summary(report(first.times, verdict, over));
  for (const t of over) log(`::error::${complaint(t).replaceAll('\n', '%0A')}`);
  for (const { file, name, why } of verdict.refused) {
    log(`::error::${where(file)}: a "// slow-test:" comment excuses nothing: ${why} (${name}).`);
  }
  for (const { file, program } of verdict.started) {
    log(
      `::error::${where(file)}: a unit test starts no program, and this starts ${program.replaceAll('\n', '%0A')}. Fake it, or name the file *.integration.test.*.`,
    );
  }
  return over.length + verdict.refused.length + verdict.started.length > 0 ? 1 : 0;
}

/* c8 ignore start: the CLI's lines */
if (isMain(import.meta.url)) {
  process.exitCode = main();
}
/* c8 ignore stop */
