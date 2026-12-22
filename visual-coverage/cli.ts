// The coverage report (ci#317, step 2), from the app's checkout or a
// collected screenshot artifact:
//
//   node <ci clone>/visual-coverage/cli.ts report <dir> [--exceptions visual-coverage.json]
//
// Reads the sidecars the visual run wrote under <dir>/coverage/ (record.ts,
// generate.ts), compares what the crawl offered with what was shot
// (compare.ts), and prints the findings, the keys shot that the crawl never
// found, what the crawl skipped or cut, and the running count of exceptions
// and handwritten scenarios, so a rising number shows on every PR. It exits 1
// on any finding, for every app at once (there is no setting an app can turn off).
//
//   node <ci clone>/visual-coverage/cli.ts gif <owner/repo> <pr> [--enforce]
//
// What the job summary says of the motion a PR adds (gif-check.ts): it never
// fails the job, unless `--enforce` is given for a try, and reads no new screen
// (that needs main's crawl). The requirement itself is held by the `Visual changes` status
// (visual-review/review.ts, visual-coverage/pr.ts), which also knows the screens the
// PR adds, and clears with the owner's ticked boxes.

import { execFileSync } from 'node:child_process';
import { globSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { isMain } from '../lib/entry.ts';
import { appRoot } from '../lib/app.ts';
import { compare } from './compare.ts';
import { checkFixture } from './fixture.ts';
import type { Answer } from './generate.ts';
import type { Report } from './compare.ts';
import { checkPr } from './gif-check.ts';
import { readFacts, sideOf } from './read.ts';

/** `gh api`, with room for the files of a large PR. */
export const gh = (args: string[]): string =>
  execFileSync('gh', ['api', ...args], { encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 });

/** The GraphQL answers the visual run's stubs gave (generate.ts), from every worker's file. */
function answersOf(dir: string): Answer[] {
  const out: Answer[] = [];
  for (const file of globSync(`${sideOf(dir)}/answers-*.json`, { cwd: dir })) {
    try {
      const o = JSON.parse(readFileSync(path.join(dir, file), 'utf8')) as { answers?: Answer[] };
      if (Array.isArray(o.answers)) out.push(...o.answers);
    } catch {
      // A file of the wrong shape is no answers: the check then says nothing, as for an app with none.
    }
  }
  return out;
}

/** The report as text, for a log or a job summary. */
export function textOf(report: Report, skipped: string[], capped: string[]): string {
  const lines = [
    report.findings.length === 0
      ? 'Visual coverage: every screen and sheet the app offers has a shot.'
      : `Visual coverage: ${report.findings.length} finding(s)`,
    ...report.findings.map((f) => `  ✗ ${f.kind}: ${f.message}`),
    ...(report.extra.length > 0 ? [`Shot, but not found by the crawl (fine): ${report.extra.join(', ')}`] : []),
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
        ? 'PR GIFs needed: no (no motion added; new screens are held by Visual changes).'
        : `PR GIFs needed: ${verdict.needs.join('; ')}\n${verdict.missing.length === 0 ? 'Present.' : verdict.missing.map((m) => `  ✗ ${m}`).join('\n')}`,
    );
    return rest.includes('--enforce') && verdict.missing.length > 0 ? 1 : 0;
  }
  if (cmd !== 'report' || !dir) {
    out('usage: cli.ts report <dir> [--exceptions <file>] | cli.ts gif <owner/repo> <pr> [--enforce]');
    return 2;
  }
  const at = rest.indexOf('--exceptions');
  const facts = readFacts(dir, at >= 0 ? rest[at + 1] : undefined);
  const report = compare(facts);
  out(textOf(report, facts.skipped, facts.capped));
  const json = rest.indexOf('--json');
  if (json >= 0)
    writeFileSync(rest[json + 1], JSON.stringify({ ...report, skipped: facts.skipped, capped: facts.capped }, null, 2));
  return report.findings.length > 0 ? 1 : 0;
}

/**
 * The fixture check (fixture.ts), after the report: it loads the app's own
 * `graphql` package, which is ESM, so it is asynchronous. Returns the exit code.
 *
 * @param dir the collected folder the report read
 * @param out where lines go
 */
export async function fixtureReport(dir: string, out: (s: string) => void = console.log): Promise<number> {
  const fixture = await checkFixture(appRoot(), answersOf(dir));
  if (fixture.note) out(fixture.note);
  for (const f of fixture.findings) out(`  ✗ ${f}`);
  return fixture.findings.length > 0 ? 1 : 0;
}

/**
 * The script's whole run: the report, then the fixture check for `report`. Returns the exit code.
 *
 * @param argv the arguments after the script
 * @param out where lines go
 */
export async function run(argv: string[], out: (s: string) => void = console.log): Promise<number> {
  const code = main(argv, out);
  const fixture = argv[0] === 'report' && argv[1] ? await fixtureReport(argv[1], out) : 0;
  return code || fixture;
}

if (isMain(import.meta.url)) process.exit(await run(process.argv.slice(2)));
