// One weekly-audit check, run from the app's checkout (audit/action.yml):
//
//     node run.ts knip [--dry-run]                    dead code
//     node run.ts jscpd [--dry-run]                   duplicated code
//     node run.ts lychee <report.json> <exit code> [--dry-run]
//                                                      broken links, from lychee-action's report
//     node run.ts graph <out dir>                     the architecture graph
//     node run.ts recheck knip|jscpd|lychee           the autofix's proof (recheck())
//
// Settings: `audit.graph` in .github/ci.json (default ["src"]). Findings never fail the run. knip
// suppressions do, as do broken tools. Those are knip exiting above 1, or lychee beyond 0 or 2.
// So is jscpd writing no report, or no `jscpd` script. `--dry-run` leaves the issue alone.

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

// `audit.graph`, the folders dependency-cruiser draws, from .github/ci.json.

/**
 * The app's `audit` settings, checked, with the defaults filled in.
 */
export function settings(config: Record<string, unknown>): { graph: string[] } {
  const { graph = ['src'] } = config;
  if (
    !Array.isArray(graph) ||
    graph.length === 0 ||
    !graph.every((p): p is string => typeof p === 'string' && p !== '' && !p.startsWith('-'))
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

// Runs the app's `jscpd` script, which must be bare `jscpd`: that also tells knip the package is used.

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

// Draws by folder (architecture.svg) and module (modules.svg, via `dot`), plus report.html, from the app's
// .dependency-cruiser.cjs. Opens no issue.

/**
 * Draws the architecture graph into `out`.
 */
export function drawGraph(root: string, folders: string[], out: string, run: Spawn) {
  const ok = (result: ReturnType<Spawn>, what: string) => {
    if (result.status !== 0) throw new Error(`${what} failed (exit ${result.status}): ${result.stderr.trim()}`);
    return result.stdout;
  };
  // The module graph (`dot`) excludes node_modules: with all packages, BoardGames' 680 KB
  // graph crashed Graphviz ("trouble in init_rank", 2026-12-21).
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
    writeFileSync(path.join(out, file), ok(run('dot', ['-Tsvg'], root, cruise(type, [...more])), 'dot'));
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

/** lychee's arguments, as audit/action.yml passes them, less `--root-dir` and files (test-checked). */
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
 * The recheck also passes rate-limited (429) links. Its job lacks a GitHub token, so more answer 429. Counting
 * them would fail good fixes.
 */
export const RECHECK_LYCHEE_ARGS = ['--accept', '100..=103,200..=299,429'];

// Uses the app's own configs and installed tool versions. A tool breaking fails the run; lychee's exit 2 just
// means broken links.

/** knip's findings. A config that hides some is a finding too, and refuses the run. */
function knipCheck(deps: Pick<Deps, 'root' | 'spawn'>): Checked {
  // An unreadable config (a knip.ts) also fails, heading the issue, but only
  // after it shows this week's findings.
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

/** The broken links in lychee's report, given its path and exit code. */
function lycheeCheck(rest: string[]): Checked {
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

type Checked = { findings: Findings; refused?: string };

/**
 * One check's findings, and the suppression that fails it, if any. `rest`
 * is lychee's report and exit code.
 */
export function findingsFor(check: string | undefined, rest: string[], deps: Pick<Deps, 'root' | 'spawn'>): Checked {
  if (check === 'knip') return knipCheck(deps);
  if (check === 'jscpd') return { findings: jscpdFindings(runJscpd(deps.root, deps.spawn), deps.root) };
  if (check === 'lychee') return lycheeCheck(rest);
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

/** Whether a fix is proved: fewer findings, and no key counted more often than before. */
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
 * The weekly autofix's recheck (ci#291), on the fixed tree with no token. Reruns
 * the check against RECHECK_DATA, leaving the issue alone. Returns the exit code.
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

// A knip suppression is listed atop the Dead code issue, synced, then fails the run. The autofix (ci#291)
// reads the `keys` and `issue` outputs and REPORT_DIR's audit-report.md. The issue needs GH_TOKEN (issues
// write).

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
    done = sync({ title, findings: findings.markdown, runUrl, date: deps.now.toISOString().slice(0, 10) }, deps.gh);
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
