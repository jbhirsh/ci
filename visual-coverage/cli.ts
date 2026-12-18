// The coverage report (ci#317, step 2), from the app's checkout or a
// collected screenshot artifact:
//
//   node <ci clone>/visual-coverage/cli.ts report <dir> [--exceptions visual-coverage.json] [--enforce]
//
// Reads the sidecars the visual run wrote under <dir>/coverage/ (record.ts,
// generate.ts), compares what the crawl offered with what was shot
// (compare.ts), and prints the findings, the keys shot that the crawl never
// found, what the crawl skipped or cut, and the running count of exceptions
// and handwritten scenarios, so a rising number shows on every PR. It exits 1
// on a finding only when it is enforcing: the check ships reporting only (ENFORCING
// below, ci's own switch, never an app's setting), and is turned on in ci once
// both apps are clean. `--enforce` forces it for a try.
//
//   node <ci clone>/visual-coverage/cli.ts gif <owner/repo> <pr> [--enforce]
//
// What the job summary says of the GIF requirement for a PR (gif-check.ts): it never
// fails the job. The requirement itself is held by the `Visual changes` status
// (visual-review/review.ts, visual-coverage/pr.ts), which also knows the screens the
// PR adds, and clears with the owner's ticked boxes.

import { execFileSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { isMain } from '../lib/entry.ts';
import { compare } from './compare.ts';
import type { Report } from './compare.ts';
import { checkPr } from './gif-check.ts';
import { readFacts } from './read.ts';

/** Whether a finding fails the job. False while the check only reports; flipped here, once both apps are clean. */
export const ENFORCING = false;

/** `gh api`, with room for the files of a large PR. */
export const gh = (args: string[]): string =>
  execFileSync('gh', ['api', ...args], { encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 });

/** The report as text, for a log or a job summary. */
export function textOf(report: Report, skipped: string[], capped: string[]): string {
  const lines = [
    report.findings.length === 0
      ? 'Visual coverage: every screen and sheet the app offers has a shot.'
      : `Visual coverage: ${report.findings.length} finding(s)`,
    ...report.findings.map((f) => `  ✗ ${f.kind}: ${f.message}`),
    ...(report.extra.length > 0
      ? [`Shot, but not found by the crawl (fine): ${report.extra.join(', ')}`]
      : []),
    ...skipped.map((s) => `  skipped (never activated): ${s}`),
    ...capped.map((s) => `  cut short: ${s}`),
    `Exceptions: ${report.exceptionCount}. Handwritten scenarios: ${report.handwrittenCount}.`,
  ];
  return lines.join('\n');
}

/**
 * The command. Returns the exit code.
 *
 * @param argv the arguments after the script
 * @param out where lines go
 */
export function main(
  argv: string[],
  out: (s: string) => void = console.log,
  api: (args: string[]) => string = gh,
): number {
  const [cmd, dir, ...rest] = argv;
  if (cmd === 'gif' && dir && /^\d+$/.test(rest[0] ?? '')) {
    const verdict = checkPr(dir, Number(rest[0]), api);
    out(
      verdict.needs.length === 0
        ? 'PR GIFs needed: no (no new screen and no motion added).'
        : `PR GIFs needed: ${verdict.needs.join('; ')}\n${verdict.missing.length === 0 ? 'Present.' : verdict.missing.map((m) => `  ✗ ${m}`).join('\n')}`,
    );
    return rest.includes('--enforce') && verdict.missing.length > 0 ? 1 : 0;
  }
  if (cmd !== 'report' || !dir) {
    out(
      'usage: cli.ts report <dir> [--exceptions <file>] [--enforce] | cli.ts gif <owner/repo> <pr> [--enforce]',
    );
    return 2;
  }
  const at = rest.indexOf('--exceptions');
  const facts = readFacts(dir, at >= 0 ? rest[at + 1] : undefined);
  const report = compare(facts);
  out(textOf(report, facts.skipped, facts.capped));
  const json = rest.indexOf('--json');
  if (json >= 0)
    writeFileSync(
      rest[json + 1],
      JSON.stringify({ ...report, skipped: facts.skipped, capped: facts.capped }, null, 2),
    );
  return (ENFORCING || rest.includes('--enforce')) && report.findings.length > 0 ? 1 : 0;
}

if (isMain(import.meta.url)) process.exit(main(process.argv.slice(2)));
