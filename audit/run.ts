// One weekly-audit check, run from the app's checkout (audit/action.yml):
//
//   node run.ts knip [--dry-run]                    dead code
//   node run.ts jscpd [--dry-run]                   duplicated code
//   node run.ts lychee <report.json> <exit code> [--dry-run]
//                                                    broken links, from the
//                                                    report lychee-action wrote
//   node run.ts graph <out dir>                     the architecture graph
//   node run.ts recheck knip|jscpd|lychee           the weekly autofix's
//                                                    proof (recheck())
//
// The graph is dependency-cruiser's picture of the import graph, by folder
// (architecture.svg) and by module (modules.svg, both drawn by Graphviz's
// `dot`), and its HTML report (report.html), from the app's own
// .dependency-cruiser.cjs, whose rules already gate every PR; the action
// uploads it as the `architecture-graph` artifact. It opens no issue.
//
// Settings, `audit` in the app's .github/ci.json:
//   graph  the folders dependency-cruiser draws (default ["src"])
//
// It runs the tool with the app's own config (knip.json or knip.jsonc,
// .jscpd.json, .lycheeignore: what each looks at stays the app's choice) and
// its installed version, turns the report into findings (audit/report.ts),
// writes them to the job summary, sets the `findings` output to their count,
// and keeps the category's tracking issue (audit/issue.ts). jscpd runs as
// the app's `jscpd` package script, which must be bare `jscpd` (its settings
// are .jscpd.json): the command anyone runs locally, and what tells knip the
// package is used. Findings never fail the run; a tool that breaks does:
// knip exiting above 1, jscpd writing no report (or the app having no
// `jscpd` script), lychee exiting other than 0 or 2 (2 is broken links).
// So does a knip suppression (audit/suppressions.ts: an `ignore*` option,
// a loosened rule, an `@public` tag, …): the knip check lists them at the
// top of the Dead code issue, counted with the findings, syncs the issue,
// then fails, so a suppression the PR-time step missed still turns the run
// red.
// `--dry-run` leaves the issue alone, for a local run or a self-test.
// For the weekly autofix (ci#291), each check also sets the outputs `keys`
// (its findings' keys, report.ts) and `issue` (the tracking issue's number,
// while it has findings), and with REPORT_DIR set writes audit-report.md
// there.
// The issue needs GH_TOKEN (issues write); the run's link comes from
// GITHUB_SERVER_URL, GITHUB_REPOSITORY and GITHUB_RUN_ID.

import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { setOutput, summary } from '../lib/actions.ts';
import { appConfig, appRoot } from '../lib/app.ts';
import { findIssue, sync } from './issue.ts';
import { jscpdFindings, knipFindings, lycheeFindings } from './report.ts';
import { KNIP_CONFIG_LOCATIONS, suppressions, suppressionsMessage } from './suppressions.ts';
import type { Findings } from './report.ts';
import type { Suppression } from './suppressions.ts';
import type { Gh } from './issue.ts';
import { isMain } from '../lib/entry.ts';

/** Each check's tracking issue. */
export const TITLES = {
  knip: 'Dead code (weekly audit)',
  jscpd: 'Duplicated code (weekly audit)',
  lychee: 'Broken links (weekly audit)',
} as const;

/**
 * The app's knip config file, for the findings' advice.
 */
export function knipConfig(root: string) {
  return KNIP_CONFIG_LOCATIONS.find((name) => existsSync(path.join(root, name))) ?? 'knip’s config';
}

/**
 * The app's `audit` settings, checked, with the defaults filled in.
 */
export function settings(config: Record<string, unknown>): { graph: string[] } {
  const { graph = ['src'] } = config;
  if (
    !Array.isArray(graph) ||
    graph.length === 0 ||
    !graph.every((p) => typeof p === 'string' && p !== '' && !p.startsWith('-'))
  ) {
    throw new Error('.github/ci.json: audit.graph must be a list of folders');
  }
  return { graph };
}

export type Spawn = (
  command: string,
  args: string[],
  cwd: string,
  input?: string,
) => { status: number | null; stdout: string; stderr: string };

export const spawn: Spawn = (command, args, cwd, input) => {
  const result = spawnSync(command, args, {
    cwd,
    input,
    encoding: 'utf8',
    maxBuffer: 256 * 1024 * 1024,
  });
  if (result.error) throw result.error;
  return { status: result.status, stdout: result.stdout, stderr: result.stderr };
};

/**
 * Runs knip and returns its JSON report. Exit 1 means findings; anything
 * above, that knip broke.
 */
export function runKnip(root: string, run: Spawn): unknown {
  const result = run('npx', ['--no-install', 'knip', '--reporter', 'json', '--no-progress'], root);
  if (result.status !== 0 && result.status !== 1) {
    throw new Error(`knip failed (exit ${result.status}): ${result.stderr.trim()}`);
  }
  return JSON.parse(result.stdout);
}

/**
 * Runs the app's `jscpd` script (its .jscpd.json), its JSON report written
 * where this reads it, and returns the report. Some apps' configs exit
 * non-zero on clones, so it's the missing report that says jscpd broke.
 */
export function runJscpd(root: string, run: Spawn): unknown {
  const pkg: unknown = JSON.parse(readFileSync(path.join(root, 'package.json'), 'utf8'));
  const scripts = (pkg as { scripts?: Record<string, unknown> }).scripts;
  if (scripts?.jscpd !== 'jscpd') {
    throw new Error(
      'package.json needs the script `"jscpd": "jscpd"`: the audit runs jscpd through it (its settings stay in .jscpd.json)',
    );
  }
  const out = mkdtempSync(path.join(tmpdir(), 'jscpd-'));
  try {
    const result = run(
      'npm',
      ['run', '--silent', 'jscpd', '--', '--reporters', 'json', '--output', out, '--silent'],
      root,
    );
    const file = path.join(out, 'jscpd-report.json');
    if (!existsSync(file)) {
      throw new Error(`jscpd wrote no report (exit ${result.status}): ${result.stderr.trim()}`);
    }
    return JSON.parse(readFileSync(file, 'utf8'));
  } finally {
    rmSync(out, { recursive: true, force: true });
  }
}

/**
 * Draws the architecture graph into `out`.
 */
export function drawGraph(root: string, folders: string[], out: string, run: Spawn) {
  const ok = (result: ReturnType<Spawn>, what: string) => {
    if (result.status !== 0)
      throw new Error(`${what} failed (exit ${result.status}): ${result.stderr.trim()}`);
    return result.stdout;
  };
  // The module graph (`dot`) leaves out node_modules: with every package an app imports drawn
  // in, BoardGames' came to 680 KB and Graphviz died on it ("trouble in init_rank", 2026-12-21),
  // failing the weekly audit's graph job. The folders' own picture is what the page is for.
  const cruise = (type: string, more: string[] = []) =>
    ok(
      run('npx', ['--no-install', 'depcruise', ...folders, ...more, '--output-type', type], root),
      `depcruise ${type}`,
    );
  mkdirSync(out, { recursive: true });
  for (const [type, file, more] of [
    ['archi', 'architecture.svg', []],
    ['dot', 'modules.svg', ['--exclude', '^node_modules']],
  ] as const) {
    writeFileSync(
      path.join(out, file),
      ok(run('dot', ['-Tsvg'], root, cruise(type, [...more])), 'dot'),
    );
  }
  writeFileSync(path.join(out, 'report.html'), cruise('html'));
  return ['architecture.svg', 'modules.svg', 'report.html'];
}

export type Deps = {
  /** the app's checkout */
  root: string;
  env: Record<string, string | undefined>;
  spawn: Spawn;
  gh: Gh;
  summary: (markdown: string) => void;
  setOutput: (name: string, value: string) => void;
  now: Date;
};

function defaultDeps(): Deps {
  return {
    root: appRoot(),
    env: process.env,
    spawn,
    gh: (args, input) => execFileSync('gh', args, { encoding: 'utf8', input }),
    summary,
    setOutput,
    now: new Date(),
  };
}

/**
 * lychee's arguments, as audit/action.yml passes them to lychee-action,
 * less `--root-dir` and the files (a test holds the two in step): the
 * recheck runs lychee itself.
 */
export const LYCHEE_ARGS = [
  '--no-progress',
  '--include-fragments',
  '--max-concurrency',
  '8',
  '--exclude-path',
  'node_modules',
  '--exclude-path',
  'dist',
];

/**
 * What the recheck adds to LYCHEE_ARGS: a link a site rate-limits (429)
 * passes. Its job has no token for GitHub's links, as the audit's has, so
 * more of them answer 429 there; counted as dead, they'd fail a fix that
 * mended the links it was given.
 */
export const RECHECK_LYCHEE_ARGS = ['--accept', '100..=103,200..=299,429'];

/**
 * One check's findings, and the suppression that fails it, if any. `rest`
 * is lychee's report and exit code.
 */
export function findingsFor(
  check: string | undefined,
  rest: string[],
  deps: Pick<Deps, 'root' | 'spawn'>,
): { findings: Findings; refused?: string } {
  if (check === 'knip') {
    // A config the scan can't read (a knip.ts) fails the run too, and heads
    // the issue as one suppression would, but only once the issue shows
    // this week's findings.
    let refused: string | undefined;
    let hidden: { config: string; list: Suppression[] } = {
      config: knipConfig(deps.root),
      list: [],
    };
    try {
      hidden = suppressions(deps.root);
    } catch (error) {
      refused = (error as Error).message;
    }
    let findings = knipFindings(runKnip(deps.root, deps.spawn), hidden.config);
    if (hidden.list.length > 0) refused = suppressionsMessage(hidden);
    if (refused) {
      const count = Math.max(1, hidden.list.length);
      const top = `### Suppressions (${count})\n\n${refused}`;
      findings = {
        count: findings.count + count,
        markdown: [top, findings.markdown].filter(Boolean).join('\n\n'),
        keys: [...Array<string>(count).fill('suppression'), ...findings.keys],
      };
    }
    return { findings, refused };
  }
  if (check === 'jscpd')
    return { findings: jscpdFindings(runJscpd(deps.root, deps.spawn), deps.root) };
  if (check === 'lychee') {
    const [report, exitCode] = rest;
    if (!report || exitCode === undefined) throw new Error('lychee <report.json> <exit code>');
    if (exitCode !== '0' && exitCode !== '2') throw new Error(`lychee failed (exit ${exitCode})`);
    const parsed: unknown = JSON.parse(readFileSync(report, 'utf8'));
    // lychee lists broken links under error_map (fail_map once). A report
    // with neither changed shape: fail, rather than read it as a clean sweep.
    // (Exit 2 alone isn't the sign: an unknown status, LinkedIn's 999, exits
    // 2 with an empty error_map.)
    const r = typeof parsed === 'object' && parsed !== null ? parsed : {};
    if (!('error_map' in r) && !('fail_map' in r)) {
      throw new Error("lychee's report has no error_map: update lycheeFindings to its format");
    }
    return { findings: lycheeFindings(parsed) };
  }
  throw new Error(
    'usage: run.ts knip|jscpd [--dry-run] | lychee <report.json> <exit code> [--dry-run] | graph <out dir> | recheck knip|jscpd|lychee',
  );
}

/** Each key's count. */
function tally(keys: string[]) {
  const counts: Map<string, number> = new Map();
  for (const key of keys) counts.set(key, (counts.get(key) ?? 0) + 1);
  return counts;
}

/**
 * Whether a fix's findings prove it: fewer than the audit's, and none the
 * audit didn't have (a key counted more often than before is new).
 */
export function compareKeys(before: string[], after: string[]) {
  const was = tally(before);
  const now = tally(after);
  const added = [...now].filter(([key, n]) => n > (was.get(key) ?? 0)).map(([key]) => key);
  const gone = [...was].reduce((sum, [key, n]) => sum + Math.max(0, n - (now.get(key) ?? 0)), 0);
  const pass = added.length === 0 && after.length < before.length;
  const lines = [`Findings: ${before.length} in the audit, ${after.length} now (${gone} gone).`];
  if (added.length > 0) lines.push('New:', ...added.map((key) => `- ${key}`));
  lines.push(
    pass
      ? 'Proved: fewer findings, and none new.'
      : added.length > 0
        ? 'Not proved: the fix added findings.'
        : 'Not proved: no fewer findings.',
  );
  return { pass, text: lines.join('\n') };
}

/** RECHECK_DATA, the audit job's `keys` output: a list of keys. */
export function parseKeys(text: string | undefined): string[] {
  let raw: unknown;
  try {
    raw = JSON.parse(text ?? '');
  } catch {
    throw new Error('RECHECK_DATA is not JSON');
  }
  if (!Array.isArray(raw) || !raw.every((k) => typeof k === 'string')) {
    throw new Error('RECHECK_DATA must be a list of keys');
  }
  return raw;
}

/**
 * The weekly autofix's recheck (ci#291), in its own job on the fixed tree
 * with no token: runs the check again (lychee as well, from PATH), never
 * touching the issue, and compares its findings with the audit's
 * (RECHECK_DATA). Returns the exit code.
 */
export function recheck(
  check: string | undefined,
  deps: Pick<Deps, 'root' | 'spawn' | 'env'>,
  log: (line: string) => void = console.log,
) {
  const before = parseKeys(deps.env.RECHECK_DATA);
  let rest: string[] = [];
  let out: string | undefined;
  if (check === 'lychee') {
    out = mkdtempSync(path.join(tmpdir(), 'lychee-'));
    const report = path.join(out, 'lychee.json');
    const args = [
      ...LYCHEE_ARGS,
      ...RECHECK_LYCHEE_ARGS,
      '--root-dir',
      deps.root,
      '--format',
      'json',
      '--output',
      report,
    ];
    const result = deps.spawn('lychee', [...args, './**/*.md'], deps.root);
    rest = [report, String(result.status)];
  }
  try {
    const { findings, refused } = findingsFor(check, rest, deps);
    if (refused) {
      log(`Not proved: ${refused}`);
      return 1;
    }
    const result = compareKeys(before, findings.keys);
    log(result.text);
    return result.pass ? 0 : 1;
  } finally {
    if (out) rmSync(out, { recursive: true, force: true });
  }
}

/**
 * Runs one check and returns what it did with the issue.
 */
export function main(argv: string[], deps: Deps = defaultDeps()) {
  const dryRun = argv.includes('--dry-run');
  const [check, ...rest] = argv.filter((arg) => arg !== '--dry-run');
  if (check === 'graph') {
    const [out] = rest;
    if (!out) throw new Error('graph <out dir>');
    const { graph } = settings(appConfig('audit', deps.root));
    const files = drawGraph(deps.root, graph, path.resolve(out), deps.spawn);
    return `Architecture graph of ${graph.join(', ')}: ${files.join(', ')}.`;
  }
  const { findings, refused } = findingsFor(check, rest, deps);
  const title = TITLES[check as keyof typeof TITLES];
  deps.summary(`## ${title}\n\n${findings.markdown || 'Nothing found.'}`);
  deps.setOutput('findings', String(findings.count));
  deps.setOutput('keys', JSON.stringify(findings.keys));
  // The weekly autofix's report (ci#291), when the action asks for one.
  if (deps.env.REPORT_DIR) {
    mkdirSync(deps.env.REPORT_DIR, { recursive: true });
    writeFileSync(
      path.join(deps.env.REPORT_DIR, 'audit-report.md'),
      `# ${title}\n\n${findings.markdown || 'Nothing found.'}\n`,
    );
  }
  let done = `${title}: ${findings.count} found (dry run, issue left alone).`;
  if (!dryRun) {
    const { GITHUB_SERVER_URL, GITHUB_REPOSITORY, GITHUB_RUN_ID } = deps.env;
    const runUrl = `${GITHUB_SERVER_URL}/${GITHUB_REPOSITORY}/actions/runs/${GITHUB_RUN_ID}`;
    done = sync(
      { title, findings: findings.markdown, runUrl, date: deps.now.toISOString().slice(0, 10) },
      deps.gh,
    );
    // The issue the autofix comments on, once it exists.
    if (findings.count > 0) {
      const issue = findIssue(deps.gh, title);
      if (issue) deps.setOutput('issue', String(issue.number));
    }
  }
  if (refused) throw new Error(refused);
  return done;
}

if (isMain(import.meta.url)) {
  const [command, check] = process.argv.slice(2);
  if (command === 'recheck') process.exitCode = recheck(check, defaultDeps());
  else console.log(main(process.argv.slice(2)));
}
