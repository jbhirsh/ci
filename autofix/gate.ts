// When autofix may act on a PR's head, from its workflow runs. Nothing waits:
// each completion asks again.
//
// - CI fixer (`pending`): once no `pull_request` run is going, so its attempt
//   sees every failure.
// - Review fixer (`green`): once ci.yml and claude-review.yml are green.
//
// CLI (GH_TOKEN, GITHUB_REPOSITORY, HEAD_SHA; empty output means go):
//
//     node gate.ts pending            running workflows (WORKFLOW_REF, BASE_REF)
//     node gate.ts green <file>...    files not yet green

import { execFileSync } from 'node:child_process';
import { appRoot } from '../lib/app.ts';
import { autofixSettings } from './settings.ts';
import { isPrRun } from '../lib/pr-run.ts';
import { isMain } from '../lib/entry.ts';
import { must } from '../lib/must.ts';

/** A workflow run as the REST API returns it, the fields read here. */
export type Run = {
  id: number;
  /** the workflow's `name:` */
  name: string;
  /** e.g. `.github/workflows/ci.yml` */
  path: string;
  event: string;
  /** the run's title, which names the PR of one started by hand (lib/pr-run.ts) */
  display_title?: string;
  status: string;
  conclusion: string | null;
};

/**
 * The stub's repo-relative path, from `github.workflow_ref`
 * (`owner/repo/.github/workflows/claude-autofix.yml@refs/heads/main`).
 */
export function workflowPath(ref: string): string {
  const match = /^[^/@]+\/[^/@]+\/(\.github\/workflows\/[^@]+)@/.exec(ref);
  if (!match) throw new Error(`not a workflow ref: ${ref}`);
  return must(match[1]);
}

/**
 * Workflow runs from the API's JSON: a page (`{ workflow_runs }`), or the
 * array of pages `gh api --paginate --slurp` prints. Throws on anything
 * else, and on a run missing a field this module reads.
 */
export function runsFromApi(json: unknown): Run[] {
  const pages = Array.isArray(json) ? json : [json];
  return pages.flatMap((page) => {
    const runs =
      typeof page === 'object' && page !== null ? (page as Record<string, unknown>).workflow_runs : undefined;
    if (!Array.isArray(runs)) throw new Error('expected a page of workflow runs');
    return runs.map((run) => {
      if (typeof run !== 'object' || run === null) throw new Error('a workflow run must be an object');
      const r = run as Record<string, unknown>;
      const conclusion = r.conclusion;
      if (
        typeof r.id !== 'number' ||
        typeof r.name !== 'string' ||
        typeof r.path !== 'string' ||
        typeof r.event !== 'string' ||
        typeof r.status !== 'string' ||
        (conclusion !== null && typeof conclusion !== 'string')
      ) {
        throw new Error(`workflow run ${String(r.id)} is missing a field`);
      }
      return {
        id: r.id,
        name: r.name,
        path: r.path,
        event: r.event,
        ...(typeof r.display_title === 'string' && { display_title: r.display_title }),
        status: r.status,
        conclusion: conclusion,
      };
    });
  });
}

// A re-run keeps its id; a new run of the same workflow has a higher one and replaces it.

/**
 * The latest run for a PR (lib/pr-run.ts) of each workflow, keyed by `key` (its name
 * or its file).
 */
export function latestRuns(runs: Run[], key: (run: Run) => string): Map<string, Run> {
  const latest: Map<string, Run> = new Map();
  for (const run of runs) {
    if (!isPrRun(run)) continue;
    const k = key(run);
    const seen = latest.get(k);
    if (!seen || run.id > seen.id) latest.set(k, run);
  }
  return latest;
}

/**
 * Unfinished `pull_request` workflows by name (fog-and-frontier #235). Only their completions start autofix. So
 * other events, its own and exempt runs mustn't hold it up.
 *
 * @param runs the head's runs
 * @param skip `self`: autofix's workflow file; `exempt`: workflow names
 */
export function pendingWorkflows(runs: Run[], { self, exempt }: { self: string; exempt: string[] }): string[] {
  const counted = runs.filter((run) => run.path !== self && !exempt.includes(run.name));
  return [...latestRuns(counted, (run) => run.path).values()]
    .filter((run) => run.status !== 'completed')
    .map((run) => run.name)
    .sort();
}

/**
 * Named workflow files whose latest run isn't green, with state. A missing run isn't green.
 *
 * @param runs the head's runs
 * @param files e.g. `ci.yml`
 */
export function notGreen(runs: Run[], files: string[]): string[] {
  const latest = latestRuns(runs, (run) => run.path.replace(/^.*\//, ''));
  return files.flatMap((file) => {
    const run = latest.get(file);
    if (!run) return [`${file} (no run)`];
    if (run.status === 'completed' && run.conclusion === 'success') return [];
    return [`${file} (${run.status}/${run.conclusion ?? 'none'})`];
  });
}

function required(name: string, env: Record<string, string | undefined>): string {
  const value = env[name];
  if (!value) throw new Error(`${name} is not set`);
  return value;
}

/**
 * The CLI, minus process handling and the API call.
 */
export function main(
  args: string[],
  env: Record<string, string | undefined>,
  { root, fetchRuns }: { root: string; fetchRuns: (repo: string, sha: string) => unknown },
): string {
  const [mode, ...files] = args;
  if (mode !== 'pending' && mode !== 'green') {
    throw new Error('usage: gate.ts pending | gate.ts green <workflow file>...');
  }
  if (mode === 'green' && files.length === 0) throw new Error('green needs workflow files');
  let skip: { self: string; exempt: string[] } = { self: '', exempt: [] };
  if (mode === 'pending') {
    const ref = `origin/${env.BASE_REF || 'main'}`;
    skip = {
      self: workflowPath(required('WORKFLOW_REF', env)),
      exempt: Object.keys(autofixSettings({ root, ref }).exempt),
    };
  }
  const repo = required('GITHUB_REPOSITORY', env);
  if (!/^[\w.-]+\/[\w.-]+$/.test(repo)) throw new Error(`GITHUB_REPOSITORY must be owner/name, not ${repo}`);
  const sha = required('HEAD_SHA', env);
  if (!/^[0-9a-f]{40}$/.test(sha)) throw new Error(`HEAD_SHA must be a commit SHA, not ${sha}`);
  const runs = runsFromApi(fetchRuns(repo, sha));
  return (mode === 'pending' ? pendingWorkflows(runs, skip) : notGreen(runs, files)).join(', ');
}

/* c8 ignore start: the CLI's lines, run by action.yml */
if (isMain(import.meta.url)) {
  const fetchRuns: (repo: string, sha: string) => unknown = (repo, sha) =>
    JSON.parse(
      execFileSync('gh', ['api', '--paginate', '--slurp', `repos/${repo}/actions/runs?head_sha=${sha}&per_page=100`], {
        encoding: 'utf8',
        maxBuffer: 64 * 1024 * 1024,
      }),
    );
  console.log(main(process.argv.slice(2), process.env, { root: appRoot(), fetchRuns }));
}
/* c8 ignore stop */
