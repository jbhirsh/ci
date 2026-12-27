// Runs an app's unit tests and fails on a slow one (ci#483; judge.ts has the limits). A test over
// its limit is timed a second time, alone and without coverage, and that time decides. A failed
// test is never run again: the step fails with the tests.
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
import { fileURLToPath } from 'node:url';
import { summary } from '../lib/actions.ts';
import { isMain } from '../lib/entry.ts';
import { marksIn } from './exceptions.ts';
import { confirmed, HARD_LIMIT, judge, type Judged, LIMIT, type Verdict } from './judge.ts';
import type { Times } from './reporter.ts';

const REPORTER = fileURLToPath(new URL('reporter.ts', import.meta.url));
const SLOWEST = 10;

type Run = { status: number; times: Times | null };
export type Runner = (command: readonly string[], cwd?: string) => Run;

/** Runs `command` with the reporter added, and reads back the times it wrote. */
export const runTimed: Runner = ([program, ...args], cwd) => {
  const dir = mkdtempSync(path.join(tmpdir(), 'test-limits-'));
  const out = path.join(dir, 'times.json');
  try {
    const { status } = spawnSync(program, [...args, '--includeTaskLocation', `--reporter=${REPORTER}`], {
      cwd,
      stdio: 'inherit',
      env: { ...process.env, TEST_TIMES: out },
    });
    return { status: status ?? 1, times: existsSync(out) ? (JSON.parse(readFileSync(out, 'utf8')) as Times) : null };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
};

const marksOf = (file: string) => marksIn(readFileSync(file, 'utf8'));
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
    '### Unit test times',
    ...sections.filter(([, rows]) => rows.length > 0).map(([title, rows]) => `**${title}**\n\n${table(rows)}`),
  ].join('\n\n');
}

/** What a failing test prints. */
export function complaint(t: Judged) {
  const fix =
    t.limit === LIMIT && t.ms <= HARD_LIMIT
      ? 'Make it faster, or add "// slow-test: <why>" above it.'
      : 'Make it faster. No comment excuses a test over 500 ms.';
  return `${where(t.file)}:${t.line} ${t.name}\ntook ${Math.round(t.ms)} ms; the limit is ${t.limit} ms.\n${fix}`;
}

export function main(command: string, run: Runner = runTimed, log: (text: string) => void = console.log): number {
  const first = run(command.trim().split(/\s+/));
  if (first.status !== 0) return first.status;
  if (!first.times || first.times.tests.length === 0) {
    log(`::error::test-limits: no test was timed. Does TEST_COMMAND pass its flags on to Vitest? (${command})`);
    return 1;
  }
  const verdict = judge(first.times, marksOf);
  let over = verdict.over;
  if (over.length > 0) {
    const files = [...new Set(over.map((t) => where(t.file)))];
    log(`test-limits: timing ${over.length} slow tests again, alone`);
    const second = run(['npx', 'vitest', 'run', ...files, '--no-file-parallelism', '--coverage.enabled=false']);
    if (second.status !== 0) return second.status;
    over = confirmed(over, second.times?.tests ?? []);
  }
  summary(report(first.times, verdict, over));
  for (const t of over) log(`::error::${complaint(t).replaceAll('\n', '%0A')}`);
  for (const { file, name } of verdict.refused) {
    log(`::error::${where(file)}: "// slow-test:" covers one test, not a describe (${name}).`);
  }
  return over.length + verdict.refused.length > 0 ? 1 : 0;
}

/* c8 ignore start: the CLI's lines */
if (isMain(import.meta.url)) {
  process.exitCode = main(process.env.TEST_COMMAND || 'npm run test:coverage --');
}
/* c8 ignore stop */
