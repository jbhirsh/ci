// What a PR's description says between a push and the new head's screenshots
// (ci#239): visual review writes its table only after the screenshot run on
// the head finishes, about 17 minutes on BoardGames, so until then the
// description kept showing the table of an older commit as if it were
// current. On a push, this replaces visual review's block with a note
// naming the new commit and linking the job that takes its shots, and empties
// the slots under the changes. The real table replaces the note when the
// review runs.
//
// It writes only when the description already has a visual-review block (a PR
// that never had a table has nothing stale), the block is for another commit,
// and the head's screenshot run hasn't finished: a finished run is the review's
// to write, in the same job, right after this step (find.ts). The record line
// stays inside the note, so that review can re-render the table from the
// pictures already uploaded instead of uploading them again.
// It uses the Actions token, which starts no workflow. A fork's PR is skipped,
// as find.ts skips it: its token is read-only.
//
//   node waiting.ts   (env: GH_TOKEN, GITHUB_REPOSITORY, GITHUB_EVENT_PATH,
//                      DEFAULT_BRANCH)

import { isPrRun } from '../lib/pr-run.ts';
import { readFileSync } from 'node:fs';
import { appConfig, appRoot } from '../lib/app.ts';
import { ghApi } from '../lib/comment.ts';
import { newest } from '../lib/github.ts';
import { place } from '../describe/describe.ts';
import { BOT, parseRecord, recordLine } from './record.ts';
import { settings } from './settings.ts';
import type { Api } from '../lib/comment.ts';
import { isMain } from '../lib/entry.ts';

/** A screenshot run, as far as this reads it. */
type Run = {
  event?: string;
  display_title?: string | null;
  id: number;
  name?: string;
  status?: string;
};

/** The note, naming the commit and linking the job that takes its shots. */
export function note(sha: string, job: { name: string; url: string }) {
  return `⏳ **Waiting for screenshots of \`${sha.slice(0, 7)}\`** from [${job.name}](${job.url}). The table here is replaced when they finish.`;
}

/**
 * Replaces a stale table with the note. Returns what it did.
 *
 * @param options payload: the pull_request event's
 */
export function waiting({
  payload,
  repo,
  main,
  workflow,
  api,
  log,
}: {
  payload: Record<string, unknown>;
  repo: string;
  main: string;
  workflow: string;
  api: Api;
  log: (line: string) => void;
}): 'written' | 'skipped' {
  const event = payload.pull_request as {
    number: number;
    state: string;
    head: { sha: string; repo: { full_name: string } | null };
    base?: { ref: string };
  };
  if (event.state !== 'open' || event.head.repo?.full_name !== repo || event.base?.ref !== main) {
    return 'skipped';
  }
  const number = event.number;
  const route = `repos/${repo}/issues/${number}`;
  const body = () => String((api('GET', route) as { body?: string | null }).body ?? '');
  const head = () => (api('GET', `repos/${repo}/pulls/${number}`) as { head: { sha: string } }).head.sha;
  // The head now, not the event's: a later push has its own run.
  const sha = head();
  const record = parseRecord(body());
  if (!record) {
    log(`visual-review: #${number} has no table to replace`);
    return 'skipped';
  }
  if (record.sha === sha) return 'skipped';

  const found = api('GET', `repos/${repo}/actions/workflows/${workflow}/runs?head_sha=${sha}&per_page=20`) as {
    workflow_runs?: Run[];
  };
  const run = newest((found.workflow_runs ?? []).filter(isPrRun));
  if (run?.status === 'completed') {
    log(`visual-review: #${number}'s run on ${sha.slice(0, 7)} has finished: its review writes the table`);
    return 'skipped';
  }
  // The run may not exist yet: the commit's checks page always does.
  const job = run
    ? {
        name: run.name ?? 'the screenshot run',
        url: `https://github.com/${repo}/actions/runs/${run.id}`,
      }
    : { name: 'its checks', url: `https://github.com/${repo}/commit/${sha}/checks` };

  const section = `${recordLine(record)}\n${note(sha, job)}`;
  const written = place(
    {
      body,
      write: (text) => {
        // A newer push meanwhile has its own step, and a table already written for this
        // head (the review's group is another) is never overwritten with the note.
        if (head() !== sha || parseRecord(body())?.sha === sha) return;
        api('PATCH', route, { body: text });
      },
      log,
    },
    BOT,
    section,
  );
  return written ? 'written' : 'skipped';
}

export function main(env: Record<string, string | undefined>, api: Api = ghApi) {
  const s = settings(appConfig('visual-review', appRoot()));
  if (!s) throw new Error('.github/ci.json has no visual-review key');
  const payload = JSON.parse(readFileSync(env.GITHUB_EVENT_PATH ?? '', 'utf8'));
  return waiting({
    payload,
    repo: env.GITHUB_REPOSITORY ?? '',
    main: env.DEFAULT_BRANCH ?? 'main',
    workflow: s.workflow,
    api,
    log: console.log,
  });
}

if (isMain(import.meta.url)) {
  main(process.env);
}
