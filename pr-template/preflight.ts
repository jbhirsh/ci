// The local preflight before a push: everything CI checks on a PR
// that a session can check on its own machine, run in one pass before
// `git push`, so a push that passes here doesn't fail there. The Claude
// push hook (hook.ts) runs it on every push of the checked-out branch; it
// reaches every app through the sync of `.claude/settings.json`, with no
// setting of the app's. It checks the commits the push adds, which are the
// ones CI checks:
//   - commit messages, with commits/check.ts's own `problems()`;
//   - formatting: the app's own Prettier, `--check` on the changed files;
//   - Semgrep, the arguments semgrep/scan.ts gives CI, on the changed files
//     inside the app's `semgrep.paths`. It is installed with pip when
//     missing; when it can't be installed or its rules can't be fetched, the
//     result says it wasn't run and the push goes on (CI stays the check);
//   - the PR's live description: its generated parts (each change's commit,
//     the Revisions frame for HEAD) are written into the live description
//     here, so the order "describe, then push" can't be got wrong, and only
//     the words are left for the author, as describe.ts lists them. The write
//     re-reads the live description right before it PATCHes and starts over
//     when it changed meanwhile, never writing over a newer edit.
//     A branch with no PR yet has no description to hold: its create is
//     checked by hook.ts.
// Every problem is reported at once. What it can't tell (no network, no
// node_modules, no PR) is a note, never a block.

import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { problems as commitProblems } from '../commits/check.ts';
import { appConfig } from '../lib/app.ts';
import { semgrepArgs, settings as semgrepSettings } from '../semgrep/scan.ts';
import { describe, findPull, repoOf } from './describe.ts';
import type { Api } from '../lib/comment.ts';
import type { Commit } from '../commits/check.ts';
import type { Sh } from './describe.ts';

/** What a command printed and how it ended. */
export type Ran = { status: number | null; output: string };

export type Deps = {
  sh: Sh;
  api: Api;
  /** runs a program in the checkout; `status` is null when it can't start */
  run: (command: string, args: string[], cwd: string, timeoutMs: number) => Ran;
  exists: (file: string) => boolean;
  /** the app's checkout */
  root: string;
};

export type Result = { problems: string[]; notes: string[] };

/** Per tool; the hook's own limit (sync/claude/settings.json) is 600 s for all of them. */
const PRETTIER_MS = 60_000;
const INSTALL_MS = 90_000;
const SEMGREP_MS = 180_000;
/** Lines of a tool's output kept in a message. */
const TAIL = 15;

/**
 * The commits the push adds, as commits/check.ts reads them.
 *
 * @param sh
 * @param base the ref they grew from
 */
export function pushCommits(sh: Sh, base: string): Commit[] {
  const log = sh('git', [
    'log',
    '--reverse',
    '--format=%H%x1f%P%x1f%an%x1f%ae%x1f%B%x1e',
    `${base}..HEAD`,
  ]);
  return log
    .split('\x1e')
    .map((r) => r.replace(/^\n/, ''))
    .filter((r) => r.trim() !== '')
    .map((record) => {
      const [sha, parents, name, email, ...message] = record.split('\x1f');
      return {
        sha: sha.slice(0, 7),
        login: /\[bot\]/.test(name + email) ? 'dependabot[bot]' : '',
        parents: parents.trim() === '' ? 0 : parents.trim().split(/\s+/).length,
        message: message.join('\x1f').replace(/\n+$/, ''),
      };
    });
}

/** The files the push changes and leaves in place, relative to the checkout. */
export function changedFiles(sh: Sh, base: string): string[] {
  return sh('git', ['diff', '--name-only', '-z', '--diff-filter=d', `${base}...HEAD`])
    .split('\0')
    .filter((f) => f !== '');
}

/** The last lines of a tool's output. */
const tail = (output: string) =>
  output
    .split('\n')
    .filter((l) => l.trim() !== '')
    .slice(-TAIL);

/**
 * What the app's Prettier would rewrite among `files`.
 *
 * @param deps
 * @param files
 */
export function formatting(deps: Deps, files: string[]): Result {
  if (files.length === 0) return { problems: [], notes: [] };
  const bin = path.join(deps.root, 'node_modules', '.bin', 'prettier');
  if (!deps.exists(bin)) {
    return {
      problems: [],
      notes: ["Prettier wasn't run: the app's node_modules has none (npm ci)."],
    };
  }
  const ran = deps.run(
    bin,
    ['--check', '--ignore-unknown', '--no-error-on-unmatched-pattern', '--', ...files],
    deps.root,
    PRETTIER_MS,
  );
  if (ran.status === 0) return { problems: [], notes: [] };
  const bad = ran.output
    .split('\n')
    .filter((l) => l.startsWith('[warn] ') && !/^\[warn\] (Code style issues|Run Prettier)/.test(l))
    .map((l) => l.slice(7));
  if (ran.status === 1 && bad.length > 0) {
    return {
      problems: [
        `formatting: Prettier would rewrite ${bad.join(', ')}. Run \`npx prettier --write ${bad.join(' ')}\` and amend the commit that owns each.`,
      ],
      notes: [],
    };
  }
  return { problems: [], notes: [`Prettier wasn't run: ${tail(ran.output).join(' | ')}`] };
}

/**
 * Semgrep over `files`, as CI runs it over the app (semgrep/scan.ts).
 *
 * @param deps
 * @param files
 */
export function semgrep(deps: Deps, files: string[]): Result {
  const { paths } = semgrepSettings(appConfig('semgrep', deps.root));
  const scoped = files.filter(
    (f) =>
      paths.length === 0 || paths.some((p) => f === p || f.startsWith(`${p.replace(/\/$/, '')}/`)),
  );
  if (scoped.length === 0) return { problems: [], notes: [] };
  if (deps.run('semgrep', ['--version'], deps.root, 30_000).status !== 0) {
    const installed = deps.run('pip', ['install', '--quiet', 'semgrep'], deps.root, INSTALL_MS);
    if (installed.status !== 0) {
      return {
        problems: [],
        notes: [`Semgrep wasn't run: it isn't installed and \`pip install semgrep\` failed.`],
      };
    }
  }
  const ran = deps.run('semgrep', semgrepArgs({ paths: scoped }), deps.root, SEMGREP_MS);
  if (ran.status === 0) return { problems: [], notes: [] };
  // With --error, 1 is a finding; anything else is Semgrep itself failing (rules not fetched).
  if (ran.status === 1) {
    return { problems: [`Semgrep found:\n${tail(ran.output).join('\n')}`], notes: [] };
  }
  return { problems: [], notes: [`Semgrep wasn't run: ${tail(ran.output).join(' | ')}`] };
}

/**
 * Writes the generated parts into the PR's live description and returns what
 * is still left for the author.
 *
 * @param deps
 * @param repo
 * @param branch
 * @param pull
 * @param pull.number
 */
export async function description(
  deps: Deps,
  repo: string,
  branch: string,
  pull: { number: number },
): Promise<Result> {
  const route = `repos/${repo}/pulls/${pull.number}`;
  const live = () => (deps.api('GET', route) as { body: string | null }).body ?? '';
  // Two tries: an edit that lands between the read and the write (a `PR changes`
  // run) is taken in on the second.
  for (let attempt = 0; attempt < 2; attempt++) {
    const before = live();
    const { body, todo } = await describe(before, { sh: deps.sh, api: deps.api, log: () => {} });
    if (live() !== before) continue;
    if (body !== before) deps.api('PATCH', route, { body });
    return {
      problems: todo.map((t) => `PR description: ${t}`),
      notes: [],
    };
  }
  return {
    problems: [
      `PR description: it changed while it was being written (a \`PR changes\` run?). Run the push again.`,
    ],
    notes: [],
  };
}

/**
 * Every local check of the push of the checked-out branch.
 *
 * @param deps
 */
export async function preflight(deps: Deps): Promise<Result> {
  const repo = repoOf(deps.sh('git', ['config', '--get', 'remote.origin.url']));
  const branch = deps.sh('git', ['rev-parse', '--abbrev-ref', 'HEAD']).trim();
  if (repo === null || branch === 'HEAD') return { problems: [], notes: [] };
  const pull = findPull(deps.api, repo, branch);
  const base =
    pull?.base ?? (deps.api('GET', `repos/${repo}`) as { default_branch: string }).default_branch;
  deps.sh('git', ['fetch', '--quiet', 'origin', base]);
  const ref = `origin/${base}`;
  const files = changedFiles(deps.sh, ref);
  const found: Result[] = [
    {
      problems: pushCommits(deps.sh, ref).flatMap((c) =>
        commitProblems(c).map((p) => `commit ${c.sha} "${c.message.split('\n')[0]}": ${p}`),
      ),
      notes: [],
    },
    formatting(deps, files),
    semgrep(deps, files),
  ];
  if (pull !== null) {
    const head = deps.sh('git', ['rev-parse', 'HEAD']).trim();
    // Only a checkout strictly behind GitHub is held back; a rebased branch (HEAD no longer
    // contains the PR's head) is the case whose Revisions row matters most.
    let behind: boolean;
    try {
      deps.sh('git', ['merge-base', '--is-ancestor', head, pull.head]);
      behind = head !== pull.head;
    } catch {
      behind = false;
    }
    found.push(
      behind
        ? {
            problems: [],
            notes: [
              "The PR description was not written: GitHub's branch is ahead of this checkout (pull it).",
            ],
          }
        : await description(deps, repo, branch, pull),
    );
  }
  return {
    problems: found.flatMap((r) => r.problems),
    notes: found.flatMap((r) => r.notes),
  };
}

/** The block message for a result, or null when the push may go. */
export function message(result: Result): string | null {
  if (result.problems.length === 0) return null;
  return [
    `Preflight: this push would fail CI. Fix all of it, then push again:`,
    ...result.problems.map((p) => `  - ${p}`),
    ...result.notes.map((n) => `  (${n})`),
  ].join('\n');
}

/** The real thing: programs run in the checkout, output captured. */
export const realRun: Deps['run'] = (command, args, cwd, timeout) => {
  const out = spawnSync(command, args, { cwd, encoding: 'utf8', timeout, maxBuffer: 64 << 20 });
  return {
    status: out.error ? null : out.status,
    output: `${out.stdout ?? ''}${out.stderr ?? ''}${out.error ? String(out.error) : ''}`,
  };
};

export const realExists = (file: string) => existsSync(file);
