import { mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { runAsScript } from '../lib/test-script.ts';
import { asPullRequest, targets } from './find.ts';
import { recordLine } from './record.ts';
import { ticked } from './run.ts';
import { start } from './start.ts';
import { waiting } from './waiting.ts';

const REPO = 'jbhirsh/app';
const HEAD = 'a'.repeat(40);
const OLD = 'b'.repeat(40);
const own = { full_name: REPO };
const env = { GITHUB_REPOSITORY: REPO, PR_NUMBER: '7', DEFAULT_BRANCH: 'main' };

const table = (sha: string) =>
  `<!-- describe:visual-review -->\n${recordLine({ sha, fingerprint: '0'.repeat(8), format: 1, layout: '0'.repeat(8), run: 3, assets: [] })}\nThe table\n<!-- /describe:visual-review -->`;

type Case = {
  body?: string;
  /** whether the head's screenshot run has finished */
  shots?: boolean;
  state?: string;
  fork?: boolean;
  config?: unknown;
  refuse?: { status: number; stderr: string };
};

/** GitHub for one PR: #7 at HEAD, against main. */
function hub({ body = '', shots = false, state = 'open', fork = false, config, refuse }: Case) {
  const posted: unknown[] = [];
  const pull = {
    number: 7,
    state,
    body,
    head: { sha: HEAD, repo: fork ? { full_name: 'other/app' } : own },
    base: { ref: 'main' },
  };
  const ci = config ?? { 'visual-review': { workflow: 'e2e.yml', job: 'E2E', folders: ['shots/**'] } };
  const run = { id: 11, event: 'pull_request', head_sha: HEAD, status: shots ? 'completed' : 'in_progress' };
  const api = (method: string, route: string, sent?: Record<string, unknown>) => {
    if (route.includes('/contents/.github/ci.json')) {
      return { content: Buffer.from(JSON.stringify(ci)).toString('base64') };
    }
    if (route === `repos/${REPO}/pulls/7`) return pull;
    if (route === `repos/${REPO}/issues/7`) {
      if (method === 'PATCH') pull.body = String(sent?.body);
      return { body: pull.body };
    }
    if (route.includes('/actions/workflows/e2e.yml/runs')) {
      return { workflow_runs: route.includes('status=completed') && !shots ? [] : [run] };
    }
    if (route === `repos/${REPO}/actions/workflows/visual-review.yml/dispatches`) {
      if (refuse) throw Object.assign(new Error('gh'), refuse);
      posted.push(sent);
      return null;
    }
    throw new Error(`unexpected ${method} ${route}`);
  };
  return { api, posted, pull };
}

/** What a started run reviews, as find.ts's main reads its event. */
const reviews = (api: ReturnType<typeof hub>['api']) =>
  targets({
    ...asPullRequest('workflow_dispatch', { inputs: { pr: '7', sha: HEAD } }, REPO, api),
    repo: REPO,
    main: 'main',
    workflow: 'e2e.yml',
    api,
    log: () => {},
    mockupIssue: () => null,
  });

describe('start', () => {
  it('starts a review of a tick or untick once the screenshots are in', async () => {
    const { api, posted } = hub({ shots: true, body: table(HEAD) });
    expect(start(env, api)).toContain('Started');
    expect(posted).toEqual([{ ref: 'main', inputs: { pr: '7', sha: HEAD } }]);
    expect(reviews(api)).toEqual([{ kind: 'pr', number: 7, run: 11 }]);
    // The started run answers a tick as a finished description run did.
    const file = path.join(await mkdtemp(path.join(tmpdir(), 'event-')), 'event.json');
    await writeFile(file, JSON.stringify({ inputs: { pr: '7', sha: HEAD } }));
    expect(ticked({ GITHUB_EVENT_NAME: 'workflow_dispatch', GITHUB_EVENT_PATH: file })).toBe(true);
  });

  it('leaves a tick made before the screenshots to their own finish, which reads the description then', () => {
    const { api, posted } = hub({});
    expect(start(env, api)).toContain('Nothing to review yet');
    expect(posted).toEqual([]);
    // Their finish reviews the head, whatever was ticked meanwhile.
    const done = hub({ shots: true });
    const got = targets({
      name: 'workflow_run',
      payload: {
        workflow_run: {
          id: 11,
          event: 'pull_request',
          head_sha: HEAD,
          head_branch: 'x',
          path: '.github/workflows/e2e.yml',
        },
      },
      repo: REPO,
      main: 'main',
      workflow: 'e2e.yml',
      api: (method: string, route: string) =>
        route.startsWith(`repos/${REPO}/commits/`) ? [done.pull] : done.api(method, route),
      log: () => {},
      mockupIssue: () => null,
    });
    expect(got).toEqual([{ kind: 'pr', number: 7, run: 11 }]);
  });

  // The finish of a description run did two things: a review of finished shots, and the waiting note.
  it.each([
    { shots: false, body: '' },
    { shots: false, body: table(HEAD) },
    { shots: false, body: table(OLD) },
    { shots: true, body: '' },
    { shots: true, body: table(HEAD) },
    { shots: true, body: table(OLD) },
  ])('starts whenever the finish of a description run had something to do: %j', (c) => {
    const { api } = hub(c);
    const reviewed = reviews(api).length > 0;
    const noted =
      waiting({
        ...asPullRequest('workflow_dispatch', { inputs: { pr: '7' } }, REPO, api),
        repo: REPO,
        main: 'main',
        workflow: 'e2e.yml',
        api,
        log: () => {},
      }) === 'written';
    const fresh = hub(c);
    start(env, fresh.api);
    expect(fresh.posted.length > 0).toBe(reviewed || noted);
  });

  it.each([{ state: 'closed' }, { fork: true }, { config: {} }])('starts nothing: %j', (c) => {
    const { api, posted } = hub({ shots: true, ...c });
    start(env, api);
    expect(posted).toEqual([]);
  });

  it("goes on where the app's caller can't be started by hand yet, and fails on any other refusal", () => {
    const early = { status: 422, stderr: "Workflow does not have 'workflow_dispatch' trigger (HTTP 422)" };
    expect(start(env, hub({ shots: true, refuse: early }).api)).toContain("isn't started by hand yet");
    expect(start(env, hub({ shots: true, refuse: { status: 404, stderr: '' } }).api)).toContain('no visual review');
    expect(start(env, hub({ shots: true, refuse: { status: 403, stderr: '' } }).api)).toContain("can't start");
    expect(() => start(env, hub({ shots: true, refuse: { status: 500, stderr: 'down' } }).api)).toThrow();
  });

  it('names the started pull request and its short commit', () => {
    expect(start(env, hub({ shots: true }).api)).toBe('Started visual review of #7 at aaaaaaa.');
  });

  it.each([
    { status: 422, stderr: 'Unexpected inputs provided (HTTP 422)' },
    { status: 409, stderr: "Workflow does not have 'workflow_dispatch' trigger" },
  ])('fails on a refusal that is not the missing trigger: %j', (refuse) => {
    expect(() => start(env, hub({ shots: true, refuse }).api)).toThrow('gh');
  });

  it('tries once more when GitHub fails, and starts it then', () => {
    const { api, posted } = hub({ shots: true });
    let failed = false;
    const flaky = (method: string, route: string, sent?: Record<string, unknown>) => {
      if (method === 'POST' && !failed) {
        failed = true;
        throw Object.assign(new Error('gh'), { status: 502 });
      }
      return api(method, route, sent);
    };
    expect(start(env, flaky)).toContain('Started');
    expect(posted).toHaveLength(1);
  });

  it.each([403, 422])('asks once when GitHub refuses with %i', (status) => {
    const { api } = hub({ shots: true });
    let asked = 0;
    const refusing = (method: string, route: string, sent?: Record<string, unknown>) => {
      if (method !== 'POST') return api(method, route, sent);
      asked += 1;
      throw Object.assign(new Error('gh'), { status, stderr: "no 'workflow_dispatch' trigger" });
    };
    start(env, refusing);
    expect(asked).toBe(1);
  });

  it('tries a 500 once more, and fails when that fails too', () => {
    const { api } = hub({ shots: true });
    let asked = 0;
    const down = (method: string, route: string, sent?: Record<string, unknown>) => {
      if (method !== 'POST') return api(method, route, sent);
      asked += 1;
      throw Object.assign(new Error('gh'), { status: 500 });
    };
    expect(() => start(env, down)).toThrow('gh');
    expect(asked).toBe(2);
  });

  it.each([404, 500])('takes a missing ci.json, not a %i failure, as no visual review', (status) => {
    const api = () => {
      throw Object.assign(new Error('gh'), { status });
    };
    if (status === 404) expect(start(env, api)).toBe('This repository has no visual review.');
    else expect(() => start(env, api)).toThrow('gh');
  });

  it('names the commit whose screenshots it waits for, by its short form', () => {
    expect(start(env, hub({}).api)).toBe(
      'Nothing to review yet: the screenshots of aaaaaaa start it when they finish.',
    );
  });

  it('starts nothing for a PR whose fork is gone', () => {
    const { api, posted, pull } = hub({ shots: true });
    Object.assign(pull.head, { repo: null });
    expect(start(env, api)).toContain('Not an open PR');
    expect(posted).toEqual([]);
  });

  it.each(['7; x', '../7', '7x', 'x7', '07', ''])('refuses %j as a pull request number', (number) => {
    expect(() => start({ ...env, PR_NUMBER: number }, hub({}).api)).toThrow('PR_NUMBER');
    const inputs = { pr: number };
    expect(() => asPullRequest('workflow_dispatch', { inputs }, REPO, hub({}).api)).toThrow(
      'not a pull request number',
    );
  });

  it.each([
    { name: 'push', payload: { inputs: { pr: '7' } } },
    { name: 'workflow_dispatch', payload: { inputs: { mockup_issue: 3 } } },
    { name: 'workflow_dispatch', payload: {} },
  ])('leaves any other event as it is: %j', ({ name, payload }) => {
    expect(asPullRequest(name, payload, REPO, hub({}).api)).toEqual({ name, payload });
  });

  it.each([{}, { inputs: {} }])('reads no tick in a hand run without a pull request: %j', async (payload) => {
    const file = path.join(await mkdtemp(path.join(tmpdir(), 'event-')), 'event.json');
    await writeFile(file, JSON.stringify(payload));
    expect(ticked({ GITHUB_EVENT_NAME: 'workflow_dispatch', GITHUB_EVENT_PATH: file })).toBe(false);
  });

  it('runs as a command line on its environment', async () => {
    await expect(runAsScript(path.join(import.meta.dirname, 'start.ts'), [], { PR_NUMBER: '' })).rejects.toThrow(
      'start needs',
    );
  });
});
