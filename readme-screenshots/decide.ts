// Whether main pushes retake screenshots: shown files (settings.ts: `shows` less `ignore`) changed
// since last success. Parent-push comparison would miss cancelled runs. Also retakes on a manual run, or
// with no last success.
//
//   node decide.ts        sets the `capture` output to true or false
//
// Needs full history (fetch-depth 0), and `gh` with actions read.

import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { setOutput } from '../lib/actions.ts';
import { appConfig, appRoot } from '../lib/app.ts';
import { pick } from '../lib/match.ts';
import { settings } from './settings.ts';
import type { Settings } from './settings.ts';
import { isMain } from '../lib/entry.ts';
import { must } from '../lib/must.ts';

/**
 * The workflow file a run belongs to, from GITHUB_WORKFLOW_REF
 * (`owner/repo/.github/workflows/readme-screenshots.yml@refs/heads/main`).
 */
export function workflowFile(ref: string | undefined) {
  const match = /\/\.github\/workflows\/([^/@]+)@/.exec(ref ?? '');
  if (!match) throw new Error(`GITHUB_WORKFLOW_REF names no workflow: ${ref}`);
  return match[1];
}

/**
 * The verdict, and why.
 */
export function decide({
  event,
  since,
  changed,
  settings: s,
}: {
  event: string;
  /** the last successful run's commit */
  since: string | null;
  /** the files changed since it (null when that commit isn't in the history) */
  changed: string[] | null;
  settings: Settings;
}): { capture: boolean; reason: string; shown: string[] } {
  if (event !== 'push') return { capture: true, reason: `run by ${event}`, shown: [] };
  if (!since) return { capture: true, reason: 'no successful run to count from', shown: [] };
  if (changed === null) {
    return { capture: true, reason: `${since.slice(0, 7)} isn't in the history`, shown: [] };
  }
  const shown = pick(changed, { include: s.shows, exclude: s.ignore });
  return shown.length > 0
    ? { capture: true, reason: `what they show changed since ${since.slice(0, 7)}`, shown }
    : { capture: false, reason: `nothing they show changed since ${since.slice(0, 7)}`, shown };
}

/** runs a command in the app's checkout, returning stdout; throws when it fails */
export type Run = (command: string, args: string[]) => string;

/**
 * The files changed between `since` and HEAD, or null when `since` isn't a
 * commit in the history.
 */
export function changedSince(since: string, run: Run): string[] | null {
  try {
    run('git', ['cat-file', '-e', `${since}^{commit}`]);
  } catch {
    return null;
  }
  return run('git', ['diff', '--name-only', since, 'HEAD']).split('\n').filter(Boolean);
}

export function main(env: Record<string, string | undefined>, run: Run, root: string) {
  const s = settings(appConfig('readme-screenshots', root));
  const event = env.GITHUB_EVENT_NAME ?? 'local';
  let since: string | null = null;
  if (event === 'push') {
    since =
      run('gh', [
        'run',
        'list',
        '--repo',
        env.GITHUB_REPOSITORY ?? '',
        '--workflow',
        must(workflowFile(env.GITHUB_WORKFLOW_REF)),
        '--branch',
        'main',
        '--status',
        'success',
        '--limit',
        '1',
        '--json',
        'headSha',
        '--jq',
        '.[0].headSha // empty',
      ]).trim() || null;
  }
  const verdict = decide({
    event,
    since,
    changed: since ? changedSince(since, run) : null,
    settings: s,
  });
  setOutput('capture', String(verdict.capture));
  return [
    `readme-screenshots: ${verdict.capture ? 'retake' : 'keep'} them: ${verdict.reason}.`,
    ...verdict.shown.map((file) => `  ${file}`),
  ];
}

if (isMain(import.meta.url)) {
  const root = appRoot();
  const run: Run = (command, args) =>
    execFileSync(command, args, { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  for (const line of main(process.env, run, path.resolve(root))) console.log(line);
}
