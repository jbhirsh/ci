// The `check` step of gif/workflow.ts: whether a finished PR run's GIFs are to be attached.
// Automatic runs (ci#49) attach from main's workflow_run copy, which a PR can't change.

import { readFileSync } from 'node:fs';
import { appRoot } from '../lib/app.ts';
import { blockKeys, isAutomatic } from './publish.ts';
import { loadSettings } from './settings.ts';
import { parseApiFiles, changedScenarios, fileScenarioName } from './changes.ts';
import { setOutputs } from './outputs.ts';

/**
 * The record job as a run names it: "gif / Record the GIFs", or a caller's "Record and Attach GIFs" (ci#230).
 * The caller's "Record the GIFs" step runs only when needed.
 */
const RECORD_JOB = /(^|\/ )Record the GIFs$/;

const OWN_JOB = /^Record and Attach GIFs$/;

const RECORD_STEP = 'Record the GIFs';

/** Whether a run's jobs recorded: the reusable's record job ran, or the caller's record step did. */
export function recordedBy(
  jobs: {
    name: string;
    conclusion: string | null;
    steps?: { name: string; conclusion: string | null }[];
  }[],
) {
  return jobs.some(
    (job) =>
      (RECORD_JOB.test(job.name) && job.conclusion !== 'skipped') ||
      (OWN_JOB.test(job.name) && job.steps?.some((step) => step.name === RECORD_STEP && step.conclusion !== 'skipped')),
  );
}

/** The commit status the automatic runs set on the PR's head. */
export const STATUS_CONTEXT = 'PR GIFs';

/** What check reads of the workflow_run event's run. */
export type WorkflowRun = {
  id: number;
  event: string;
  conclusion: string | null;
  head_sha: string;
  head_branch?: string;
  html_url: string;
  head_repository?: { full_name?: string; owner?: { login?: string } } | null;
  pull_requests?: { number: number }[];
};

/** What check reads of the PR. */
export type Pull = {
  number: number;
  state: string;
  body?: string | null;
  head: { sha: string; repo: { full_name: string } | null };
};

/**
 * Whether to look further: a finished pull_request run, success or failure. A cancelled one was overtaken.
 *
 * @param run
 * @param repo this repository, owner/name
 */
export function screenRun(run: WorkflowRun, repo: string): { ignore: string } | { fork: boolean } {
  if (run.event !== 'pull_request') return { ignore: `a ${run.event} run, not a PR's` };
  if (run.conclusion !== 'success' && run.conclusion !== 'failure') {
    return { ignore: `the run ended ${run.conclusion}` };
  }
  return { fork: run.head_repository?.full_name !== repo };
}

/** What check decided. */
export type Verdict = {
  /** attach (or only prune) with the token */
  go: boolean;
  /** the PR changes a scenario, so GIFs are made and attached */
  record: boolean;
  /** those scenarios' names */
  names: string[];
  /** the commit status to set now */
  status: { state: 'pending' | 'success'; description: string } | null;
  /** for the log */
  why: string;
};

/**
 * What to do with a run screenRun passed: never the token for forks, nothing for moved or closed PRs. Web trusts
 * `recorded`; sift checks the diff.
 *
 * @param facts changed: the PR's scenarios; recorded: whether the record job ran
 */
export function checkRun({
  run,
  pull,
  repo,
  fork,
  changed,
  source,
  recorded,
}: {
  run: WorkflowRun;
  pull: Pull;
  repo: string;
  fork: boolean;
  changed: readonly string[];
  source: 'web' | 'ci-videos';
  recorded?: boolean;
}): Verdict {
  const names = [...new Set(changed.map(fileScenarioName))].sort();
  const any = source === 'web' ? recorded === true : names.length > 0;
  const none = { go: false, record: false, names, status: null };
  if (pull.state !== 'open') return { ...none, why: `#${pull.number} is ${pull.state}` };
  if (pull.head.sha !== run.head_sha) {
    return {
      ...none,
      why: `#${pull.number}'s head is ${pull.head.sha.slice(0, 7)} now, not ${run.head_sha.slice(0, 7)}: its own run follows`,
    };
  }
  if (fork || pull.head.repo?.full_name !== repo) {
    return {
      ...none,
      status: any
        ? {
            state: 'success',
            description:
              source === 'web'
                ? "A fork's PR: recorded, not attached. Run PR GIFs by hand if you trust it"
                : "A fork's PR: not recorded here. Run PR GIFs by hand if you trust it",
          }
        : null,
      why: `#${pull.number} is a fork's: nothing is attached`,
    };
  }
  if (any) {
    return {
      go: true,
      record: true,
      names,
      status: {
        state: 'pending',
        description: source === 'web' ? 'Checking and attaching the GIFs' : 'Making and attaching the GIFs',
      },
      why: `#${pull.number} changes ${names.join(', ') || 'its GIF scenarios'}`,
    };
  }
  const body = pull.body ?? '';
  const prune = blockKeys(body).filter((key) => isAutomatic(body, key));
  return {
    ...none,
    go: prune.length > 0,
    why:
      prune.length > 0
        ? `#${pull.number} no longer changes ${prune.join(', ')}: dropping their GIFs`
        : `#${pull.number} changes no GIF scenario`,
  };
}

// Automatic runs (ci#49) attach from main's workflow_run copy, which a PR can't change. A fork's PR is never
// attached, nor recorded on main for sift.

type GhApi = (args: string[]) => string;

/** The open PR whose head the run is for, if there is one. */
function pullOf(run: WorkflowRun, { repo, fork }: { repo: string; fork: boolean }, api: GhApi): Pull | undefined {
  if (fork) {
    // GitHub leaves a fork's run without its PR: find it by its branch.
    const owner = run.head_repository?.owner?.login ?? '';
    const label = encodeURIComponent(`${owner}:${run.head_branch ?? ''}`);
    const open = JSON.parse(api([`repos/${repo}/pulls?state=open&head=${label}&per_page=100`])) as Pull[];
    return open.find((p) => p.head.sha === run.head_sha);
  }
  const number = run.pull_requests?.[0]?.number;
  return number ? (JSON.parse(api([`repos/${repo}/pulls/${number}`])) as Pull) : undefined;
}

/** The PR's changed files, when the app records scenarios at all. */
function prChanges(settings: ReturnType<typeof loadSettings>, repo: string, pull: Pull, api: GhApi) {
  if (!settings.scenarios) return [];
  const route = `repos/${repo}/pulls/${pull.number}/files?per_page=100`;
  return parseApiFiles(api(['--paginate', route, '--jq', '.[] | {filename, status}']));
}

function jobsRecorded(repo: string, runId: number, api: GhApi) {
  const { jobs } = JSON.parse(api([`repos/${repo}/actions/runs/${runId}/jobs?per_page=100`])) as {
    jobs: Parameters<typeof recordedBy>[0];
  };
  return recordedBy(jobs);
}

function postStatus(api: GhApi, route: string, status: { state: string; description: string }, target: string) {
  const fields = [`state=${status.state}`, `context=${STATUS_CONTEXT}`, `description=${status.description}`];
  api(['-X', 'POST', route, ...[...fields, `target_url=${target}`].flatMap((f) => ['-f', f])]);
}

/**
 * On workflow_run: decides from the run and PR by API (screenRun, checkRun). Writes `go`, `record`, `pr`, `head`,
 * `scenarios`, `artifact-run`, `run-url`, `report` and the status. Reads only main's checkout.
 */
export function checkStep(
  env: Record<string, string | undefined>,
  api: (args: string[]) => string,
  log: (line: string) => void,
) {
  const repo = env.GITHUB_REPOSITORY ?? '';
  const event = JSON.parse(readFileSync(env.GITHUB_EVENT_PATH ?? '', 'utf8')) as {
    workflow_run?: WorkflowRun;
  };
  const run = event.workflow_run;
  if (!run) throw new Error('pr-gif: check runs on a workflow_run event');
  const stop = (why: string) => {
    log(`pr-gif: nothing to do: ${why}`);
    setOutputs(env, { go: false, record: false, report: false, pr: '', head: run.head_sha });
    return 0;
  };
  const screened = screenRun(run, repo);
  if ('ignore' in screened) return stop(screened.ignore);
  const { fork } = screened;
  const pull = pullOf(run, { repo, fork }, api);
  if (!pull) return stop(`no open PR has ${run.head_sha.slice(0, 7)} as its head`);
  const settings = loadSettings(appRoot());
  const changed = changedScenarios(prChanges(settings, repo, pull, api), settings.scenarios, settings.source);
  // A web app's run says whether it recorded: its record job ran.
  const recorded = settings.source === 'web' ? jobsRecorded(repo, run.id, api) : undefined;
  const verdict = checkRun({ run, pull, repo, fork, changed, source: settings.source, recorded });
  log(`pr-gif: ${verdict.why}`);
  const server = env.GITHUB_SERVER_URL ?? 'https://github.com';
  const thisRun = `${server}/${repo}/actions/runs/${env.GITHUB_RUN_ID ?? ''}`;
  const web = settings.source === 'web';
  setOutputs(env, {
    go: verdict.go,
    record: verdict.record,
    report: verdict.record,
    pr: verdict.go ? pull.number : '',
    head: run.head_sha,
    scenarios: verdict.names.join(','),
    'artifact-run': web ? run.id : '',
    'run-url': web ? run.html_url : thisRun,
  });
  if (verdict.status) {
    postStatus(api, `repos/${repo}/statuses/${run.head_sha}`, verdict.status, fork && web ? run.html_url : thisRun);
  }
  return 0;
}
