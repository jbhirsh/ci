// The README screenshot bot's one PR, from bot/readme-screenshots, run by action.yml in the job
// holding the token (no npm). Changed: fresh branch from main (never behind), auto-merge on.
// Unchanged: close it, as its pictures are outdated. No capture: update it, so an up-to-date branch
// rule never stalls it.
//
// Reads CAPTURE, CHANGED, SHOTS, SOURCE_PR, RUN_URL, GITHUB_REPOSITORY and settings.

import { execFileSync } from 'node:child_process';
import { copyFileSync } from 'node:fs';
import path from 'node:path';
import { appConfig, appRoot } from '../lib/app.ts';
import { BRANCH, CHANGED_RATIO, isShotName, settings } from './settings.ts';
import { isMain } from '../lib/entry.ts';

const BOT = [
  '-c',
  'user.name=github-actions[bot]',
  '-c',
  'user.email=41898282+github-actions[bot]@users.noreply.github.com',
];

/**
 * The replaced files, checked: names only, PNGs only.
 */
export function changedFiles(changed: string | undefined): string[] {
  const files = (changed ?? '').split(/\s/).filter(Boolean);
  const bad = files.filter((f) => !isShotName(f));
  if (bad.length > 0) throw new Error(`not a screenshot name: ${bad.join(', ')}`);
  return files;
}

/**
 * What to do with the bot PR.
 */
export function plan({
  capture,
  files,
  open,
}: {
  capture: boolean;
  files: string[];
  /** the open bot PR's number, '' when there's none */
  open: string;
}): 'publish' | 'close' | 'update' | 'none' {
  if (files.length > 0) return 'publish';
  if (!open) return 'none';
  return capture ? 'close' : 'update';
}

/**
 * Where the shots came from, for the description and the commit.
 */
function origin(source: string, sourcePr: string | undefined) {
  return sourcePr ? `${source}, for #${sourcePr}` : source;
}

/**
 * The bot PR's description.
 */
export function prBody({
  repo,
  dir,
  base,
  head,
  files,
  source,
  sourcePr,
  runUrl,
}: {
  repo: string;
  dir: string;
  base: string;
  head: string;
  files: string[];
  source: string;
  sourcePr?: string;
  runUrl?: string;
}) {
  // Before and after are linked by SHA, so a later push can't change them.
  const raw = (sha: string, file: string) => `https://raw.githubusercontent.com/${repo}/${sha}/${dir}/${file}`;
  return [
    '## Goal',
    '',
    `The README's screenshots no longer matched the app at ${base.slice(0, 7)}, so they were ` +
      `taken again from ${origin(source, sourcePr)}${runUrl ? ` ([run](${runUrl}))` : ''}. Only ` +
      `screenshots where over ${CHANGED_RATIO * 100}% of the pixels changed are replaced.`,
    '',
    '## Changes',
    '',
    '| Screenshot | Before (`main`) | After |',
    '|---|---|---|',
    ...files.map(
      (file) =>
        `| \`${file}\` | <img src="${raw(base, file)}" width="300"> | <img src="${raw(head, file)}" width="300"> |`,
    ),
    '',
    '## Checklist',
    '',
    '- [x] Pictures only: no code changed. Merges itself once the required checks pass.',
  ].join('\n');
}

/** runs git or gh in the app's checkout, returning stdout; throws on failure */
export type Run = (command: string, args: string[], input?: string) => string;

/**
 * Brings the bot PR in line with the capture, and says what it did.
 */
export function main(env: Record<string, string | undefined>, run: Run, root: string) {
  const s = settings(appConfig('readme-screenshots', root));
  const files = changedFiles(env.CHANGED);
  const repo = env.GITHUB_REPOSITORY ?? '';
  const open = run('gh', [
    'pr',
    'list',
    '--repo',
    repo,
    '--head',
    BRANCH,
    '--state',
    'open',
    '--json',
    'number',
    '--jq',
    '.[0].number // empty',
  ]).trim();
  const action = plan({ capture: env.CAPTURE === 'true', files, open });
  if (action === 'none') return 'No open bot PR and nothing to replace.';
  if (action === 'update') {
    try {
      run('gh', ['pr', 'update-branch', open, '--repo', repo, '--rebase']);
    } catch (error) {
      // Already up to date is what this wanted.
      if (!/already up.to.date/i.test(String(error))) throw error;
    }
    return `Brought #${open} up to date with main.`;
  }
  if (action === 'close') {
    run('gh', [
      'pr',
      'close',
      open,
      '--repo',
      repo,
      '--delete-branch',
      '--comment',
      'The screenshots match the app again, so these are out of date.',
    ]);
    return `Closed #${open}: its screenshots are out of date.`;
  }
  if (!env.SHOTS) throw new Error('SHOTS names no folder of screenshots');
  const base = run('git', ['rev-parse', 'HEAD']).trim();
  run('git', ['switch', '-C', BRANCH]);
  for (const file of files) copyFileSync(path.join(env.SHOTS, file), path.join(root, s.dir, file));
  run('git', ['add', '--', ...files.map((file) => `${s.dir}/${file}`)]);
  run('git', [
    ...BOT,
    'commit',
    '-q',
    '-m',
    'Refresh the README screenshots',
    '-m',
    `The app's look changed at ${base.slice(0, 7)}, so the README's screenshots were taken ` +
      `again from ${origin(s.source, env.SOURCE_PR)}; these changed visibly: ${files.join(', ')}.`,
  ]);
  run('git', ['push', '--force', 'origin', BRANCH]);
  const head = run('git', ['rev-parse', 'HEAD']).trim();
  const body = prBody({
    repo,
    dir: s.dir,
    base,
    head,
    files,
    source: s.source,
    sourcePr: env.SOURCE_PR || undefined,
    runUrl: env.RUN_URL || undefined,
  });
  let pr = open;
  if (pr) {
    run('gh', ['pr', 'edit', pr, '--repo', repo, '--body-file', '-'], body);
  } else {
    run(
      'gh',
      [
        'pr',
        'create',
        '--repo',
        repo,
        '--base',
        'main',
        '--head',
        BRANCH,
        '--title',
        'Refresh the README screenshots',
        '--body-file',
        '-',
      ],
      body,
    );
    pr = run('gh', [
      'pr',
      'list',
      '--repo',
      repo,
      '--head',
      BRANCH,
      '--state',
      'open',
      '--json',
      'number',
      '--jq',
      '.[0].number',
    ]).trim();
  }
  // Rebase, as Dependabot's PRs merge (dependabot-merge): BoardGames refuses a squash.
  run('gh', ['pr', 'merge', pr, '--repo', repo, '--auto', '--rebase']);
  return `${open ? 'Updated' : 'Opened'} #${pr} with ${files.join(', ')}.`;
}

if (isMain(import.meta.url)) {
  const root = appRoot();
  const run: Run = (command, args, input) =>
    execFileSync(command, args, {
      cwd: root,
      encoding: 'utf8',
      input,
      stdio: ['pipe', 'pipe', 'pipe'],
    });
  console.log(main(process.env, run, root));
}
