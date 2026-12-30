// Semgrep SAST, each app's required `Semgrep` check (ci#230) and weekly scan. `--config auto` pulls
// rulesets anonymously; `--error` fails on any finding. Setting `semgrep.paths` limits what is
// scanned. Its JSON becomes report.ts's report; autofix reads that and the outputs (ci#290).

import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { setOutput } from '../lib/actions.ts';
import { appConfig, appRoot } from '../lib/app.ts';
import { isMain } from '../lib/entry.ts';
import { parseOutput, renderReport } from './report.ts';

// The apps' shared allowlist: conflicts with shared conventions, never vulnerabilities. Remove one
// to re-enable it. There is no `// nosemgrep` (`--disable-nosem`) and no `.semgrepignore`.
export const EXCLUDED_RULES = [
  // The apps track floating major action tags (@v7) for patch and minor
  // updates, a trade-off they accepted over SHA pinning.
  'yaml.github-actions.security.github-actions-mutable-action-tag.github-actions-mutable-action-tag',
  // Supply-chain policy (delaying new versions), not defects: a
  // deliberate dependency decision, not this gate's.
  'package_managers.dependabot.dependabot-missing-cooldown.dependabot-missing-cooldown',
  'package_managers.npm.npm-missing-minimum-release-age.npm-missing-minimum-release-age',
];

/**
 * The app's `semgrep` settings, checked.
 */
export function settings(config: Record<string, unknown>): { paths: string[] } {
  const { paths = [] } = config;
  if (!Array.isArray(paths) || !paths.every((p): p is string => typeof p === 'string' && p !== '')) {
    throw new Error('.github/ci.json: semgrep.paths must be a list of paths');
  }
  for (const p of paths) {
    if (path.isAbsolute(p) || p.split(/[\\/]/).includes('..')) {
      throw new Error(`.github/ci.json: semgrep.paths must stay in the checkout: ${p}`);
    }
  }
  return { paths };
}

/**
 * Semgrep's command line for these settings.
 */
export function semgrepArgs({ paths }: { paths: string[] }, jsonOutput?: string): string[] {
  return [
    'scan',
    '--config',
    'auto',
    '--error',
    '--disable-nosem',
    ...(jsonOutput ? [`--json-output=${jsonOutput}`] : []),
    ...EXCLUDED_RULES.flatMap((rule) => ['--exclude-rule', rule]),
    ...(paths.length > 0 ? paths : ['.']),
  ];
}

/**
 * What a fix for a finding may change (the weekly autofix's `allowed`):
 * what the scan reads, as globs.
 */
export function allowedGlobs({ paths }: { paths: string[] }): string[] {
  if (paths.length === 0) return ['**'];
  return paths.flatMap((p) => {
    const clean = p
      .replace(/\\/g, '/')
      .replace(/^\.\//, '')
      .replace(/(?<!\/)\/+$/, '');
    return clean === '.' || clean === '' ? ['**'] : [clean, `${clean}/**`];
  });
}

/**
 * The settings' paths that aren't in the checkout.
 */
export function missingPaths({ paths }: { paths: string[] }, root: string): string[] {
  return paths.filter((p) => !existsSync(path.join(root, p)));
}

/**
 * Runs Semgrep over the app's checkout and returns its exit code.
 *
 * @param root
 * @param run runs a command
 *   with its output shown, returning its exit code
 * @param log
 */
export function main(
  root: string,
  run: (command: string, args: string[], cwd: string) => number | null,
  log: (line: string) => void = console.error,
  env: Record<string, string | undefined> = process.env,
) {
  const options = settings(appConfig('semgrep', root));
  const missing = missingPaths(options, root);
  if (missing.length > 0) {
    log(`::error::semgrep.paths names what isn't there: ${missing.join(', ')}`);
    return 1;
  }
  const dir = path.resolve(root, env.REPORT_DIR || 'reports');
  mkdirSync(dir, { recursive: true });
  const json = path.join(dir, 'semgrep.json');
  const status = run('semgrep', semgrepArgs(options, json), root) ?? 1;
  const output = parseOutput(existsSync(json) ? readFileSync(json, 'utf8') : null);
  if (output) {
    const runUrl = `${env.GITHUB_SERVER_URL ?? 'https://github.com'}/${env.GITHUB_REPOSITORY ?? ''}/actions/runs/${env.GITHUB_RUN_ID ?? ''}`;
    writeFileSync(path.join(dir, 'semgrep-report.md'), renderReport(output, { runUrl, sha: env.GITHUB_SHA ?? '' }));
  }
  setOutput('findings', String(output?.findings.length ?? 0));
  setOutput('allowed', allowedGlobs(options).join('\n'));
  return status;
}

if (isMain(import.meta.url)) {
  process.exitCode = main(appRoot(), (command, args, cwd) => {
    const result = spawnSync(command, args, { cwd, stdio: 'inherit' });
    if (result.error) throw result.error;
    return result.status;
  });
}
