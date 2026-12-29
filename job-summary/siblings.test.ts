import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { REPORTING, noReports, runsPath, siblingsOf, workflowOf } from './siblings.ts';
import type { SiblingRun } from './siblings.ts';

const REPO = 'jbhirsh/sift';

const run = (id: number, over: Partial<SiblingRun> = {}): SiblingRun => ({
  id,
  run_number: id,
  name: 'CI',
  event: 'pull_request',
  conclusion: 'success',
  head_branch: 'feat',
  head_sha: 'abcdef1234',
  created_at: '2026-10-29T11:00:00Z',
  html_url: `https://gh/run/${id}`,
  actor: { login: 'jbhirsh' },
  head_repository: { full_name: REPO },
  ...over,
});

const ids = (runs: SiblingRun[], own = 1) => siblingsOf({ workflow_runs: runs }, REPO, own).map((r) => r.id);

describe('siblingsOf', () => {
  it('keeps the other reporting runs of the commit, oldest first', () => {
    const runs = [run(3, { name: 'Visual shots · PR #7' }), run(2, { conclusion: 'failure' }), run(1)];
    expect(ids(runs)).toEqual([2, 3]);
  });

  it('leaves out a run with no reports to give', () => {
    expect(ids([run(2, { name: 'PR' }), run(3, { conclusion: 'skipped' })])).toEqual([]);
    // A cancelled run can still hold the reports of the jobs that finished.
    expect(ids([run(4, { conclusion: 'cancelled' }), run(5, { conclusion: null })])).toEqual([4, 5]);
  });

  it('never takes a run whose code must not write the pages', () => {
    const runs = [
      run(2, { head_repository: { full_name: 'someone/sift' } }),
      run(3, { head_repository: null }),
      run(4, { actor: { login: 'dependabot[bot]' } }),
      run(5, { event: 'workflow_dispatch', head_branch: 'dependabot/npm_and_yarn/x' }),
      run(6, { event: 'workflow_dispatch', head_branch: null, actor: null }),
      // A person's push to a Dependabot branch is theirs, not the bot's.
      run(7, { head_branch: 'dependabot/npm_and_yarn/x' }),
    ];
    expect(ids(runs)).toEqual([6, 7]);
  });

  it('reads an answer with no runs as none', () => {
    expect(siblingsOf(null, REPO, 1)).toEqual([]);
    expect(siblingsOf({}, REPO, 1)).toEqual([]);
  });
});

describe('runsPath and workflowOf', () => {
  it("lists a commit's finished runs", () => {
    expect(runsPath(REPO, 'abc')).toBe('repos/jbhirsh/sift/actions/runs?head_sha=abc&status=completed&per_page=100');
  });

  it('drops what a run-name adds', () => {
    expect(workflowOf('Visual shots · PR #7')).toBe('Visual shots');
    expect(workflowOf('CI')).toBe('CI');
  });
});

describe('noReports', () => {
  it("knows gh's two ways of saying a run uploaded nothing to take", () => {
    expect(noReports('no valid artifacts found to download')).toBe(true);
    expect(noReports('no artifact matches any of the names or patterns provided')).toBe(true);
    expect(noReports('HTTP 403: API rate limit exceeded')).toBe(false);
  });
});

describe('REPORTING', () => {
  it("is the synced caller's list of workflows", () => {
    const caller = readFileSync(path.join(import.meta.dirname, '../sync/callers/job-reports.yml'), 'utf8');
    const listed = /^ {4}workflows: \[(.*)\]$/m.exec(caller)?.[1]?.split(', ');
    expect(listed).toEqual(REPORTING);
  });
});

describe('job-reports.yml', () => {
  it('takes no runner for a canceled run', () => {
    const text = readFileSync(path.join(import.meta.dirname, '../.github/workflows/job-reports.yml'), 'utf8');
    expect(text).toContain("github.event.workflow_run.conclusion != 'cancelled' &&");
  });
});
