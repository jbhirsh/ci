import { afterEach, describe, expect, it, vi } from 'vitest';
import { alert, asApp, comment, failures, told } from './alert.ts';
import { importOnly, runAsScript } from '../lib/test-script.ts';
import type { Api } from '../lib/comment.ts';

vi.mock('node:child_process', async () => (await import('../lib/test-programs.ts')).childProcess);

afterEach(() => {
  vi.restoreAllMocks();
});

const REPO = 'o/r';
const NOW = Date.parse('2026-12-28T12:00:00Z');
const OLD = '2026-12-28T11:30:00Z';
const FRESH = '2026-12-28T11:30:01Z';
const [A, B] = ['a'.repeat(40), 'b'.repeat(40)];

const check = (over = {}) => ({
  id: 1,
  name: 'E2E',
  conclusion: 'failure' as string | null,
  completed_at: OLD as string | null,
  html_url: 'https://x/1',
  app: { slug: 'e2e' },
  ...over,
});
const status = (over = {}) => ({
  context: 'PR / Visual changes',
  state: 'failure',
  description: 'Main has no screenshots of a7de553' as string | null,
  target_url: null as string | null,
  updated_at: OLD,
  ...over,
});
const pull = (over = {}) => ({
  number: 7,
  user: { type: 'User' } as { type: string } | null,
  head: { sha: A, ref: 'claude/x', repo: { full_name: REPO } as { full_name: string } | null },
  base: { ref: 'main' },
  mergeable: true as boolean | null,
  ...over,
});
const bot = (id: number, body: string, login = 'github-actions[bot]') => ({ id, body, user: { login } });

describe('failures', () => {
  it('says what failed, linked', () => {
    expect(failures([check()], [status()], [], NOW)).toEqual([
      { key: 'check e2e E2E', line: '[`E2E`](https://x/1) failed', fresh: false },
      {
        key: 'status PR / Visual changes',
        line: '`PR / Visual changes` failed: Main has no screenshots of a7de553',
        fresh: false,
      },
    ]);
  });

  it.each([
    ['passed', { conclusion: 'success' }],
    ['was cancelled', { conclusion: 'cancelled' }],
    ['is running', { conclusion: null, completed_at: null }],
  ])('leaves out a check that %s', (_, over) => {
    expect(failures([check(over)], [], [], NOW)).toEqual([]);
  });

  it('calls a failure fresh for half an hour', () => {
    const both = failures([check({ completed_at: FRESH })], [status({ updated_at: FRESH })], [], NOW);
    expect(both.map((f) => f.fresh)).toEqual([true, true]);
  });

  it('counts a check that ran out of time', () => {
    expect(failures([check({ conclusion: 'timed_out' })], [], [], NOW)).toHaveLength(1);
  });

  it.each([[[1, 2]], [[2, 1]]])('reads only the newest run of a name, in either order: %j', (ids) => {
    const runs = ids.map((id) => check({ id, conclusion: id === 2 ? 'success' : 'failure' }));
    expect(failures(runs, [], [], NOW)).toEqual([]);
  });

  it("doesn't let a pass of one workflow hide a failure of another's job of the same name", () => {
    const runs = [1, 2].map((id) => ({ id, path: `${id}.yml`, event: 'push', status: 'completed', run_attempt: 1 }));
    const checks = [1, 2].map((id) =>
      check({ id, details_url: `https://x/runs/${id}/job/9`, conclusion: id === 2 ? 'success' : 'failure' }),
    );
    expect(failures(checks, [], runs, NOW)).toHaveLength(1);
  });

  it.each([
    ['is pending', { state: 'pending' }],
    ["waits for the owner's tick", { description: '2 screens changed: tick "Screens approved" in the Checklist' }],
  ])('leaves out a status that %s', (_, over) => {
    expect(failures([], [status(over)], [], NOW)).toEqual([]);
  });

  it('counts a status that asks for a tick after something the thread must fix', () => {
    const description = 'a has no GIF; 1 new exception: tick "New exceptions approved" once you\'ve looked';
    expect(failures([], [status({ description })], [], NOW)).toHaveLength(1);
  });

  it('counts a status in error, with no description', () => {
    expect(failures([], [status({ state: 'error', description: null, context: 'Vercel' })], [], NOW)).toEqual([
      { key: 'status Vercel', line: '`Vercel` failed', fresh: false },
    ]);
  });

  it("can't have a name write Markdown or HTML of its own", () => {
    const [fault] = failures([check({ name: '`a`](https://evil)\n<!-- b ', html_url: 'https://x/1' })], [], [], NOW);
    expect(fault.line).toBe('[`a (https://evil) !-- b`](https://x/1) failed');
  });
});

describe('comment and told', () => {
  const [one, two] = [
    { key: 'conflict', line: 'It conflicts with `main`' },
    { key: 'check a --> b', line: '`a` failed' },
  ];

  it('reads back which faults of which commit it told', () => {
    const body = comment(A, [one, two]);
    expect(body).toContain('**This PR is red** at `aaaaaaa`:');
    expect(body).toContain('- It conflicts with `main`\n- `a` failed');
    expect(told(body, A)).toEqual([one.key, two.key]);
    expect(told(body, B)).toEqual([]);
  });
});

/** GitHub with these open PRs. `reads` answers each read of a PR in turn, the last for good. */
function github({
  pulls = [pull()],
  reads = [] as unknown[],
  checks = [] as unknown[],
  statuses = [] as unknown[],
  comments = [] as unknown[],
  broken = 0,
}) {
  const writes: { did: string; body?: string }[] = [];
  const left = [...(reads.length > 0 ? reads : pulls)];
  const api: Api = (method, route, body) => {
    if (method !== 'GET') {
      writes.push({ did: `${method} ${route}`, ...(body && { body: String(body.body) }) });
      return null;
    }
    if (route.startsWith(`repos/${REPO}/pulls?state=open&`)) return pulls;
    const one = /\/pulls\/(\d+)$/.exec(route);
    if (one) {
      if (Number(one[1]) === broken) throw new Error('HTTP 502');
      const got = left.length > 1 ? left.shift() : left[0];
      if (got instanceof Error) throw got;
      return got;
    }
    if (route.startsWith(`repos/${REPO}/commits/${A}/check-runs?`)) return { check_runs: checks };
    if (route.startsWith(`repos/${REPO}/commits/${A}/status?`)) return { statuses };
    if (route.startsWith(`repos/${REPO}/actions/runs?head_sha=${A}&`)) return { workflow_runs: [] };
    if (route.startsWith(`repos/${REPO}/issues/7/comments?`)) return comments;
    throw new Error(`unexpected ${route}`);
  };
  const say = vi.fn<(line: string) => void>();
  return { writes, say, run: (event = 'schedule') => alert(REPO, api, NOW, event, say) };
}

const POST = `POST repos/${REPO}/issues/7/comments`;
const CONFLICT = { key: 'conflict', line: 'It conflicts with `main`' };

describe('alert', () => {
  it('leaves a PR with nothing wrong alone', () => {
    const g = github({
      pulls: [pull({ user: null })],
      comments: [bot(1, 'job reports'), { id: 2, user: null }, { ...bot(3, ''), body: null }],
    });
    expect(g.run()).toBe(0);
    expect(g.writes).toEqual([]);
    expect(g.say).not.toHaveBeenCalled();
  });

  it('comments on a conflict and a failure at once', () => {
    const g = github({ pulls: [pull({ mergeable: false })], checks: [check()] });
    g.run();
    expect(g.writes).toEqual([
      {
        did: POST,
        body: comment(A, [CONFLICT, { key: 'check e2e E2E', line: '[`E2E`](https://x/1) failed' }]),
      },
    ]);
    expect(g.say).toHaveBeenCalledWith('#7: told of conflict, check e2e E2E');
  });

  it('tells a commit of the same fault once', () => {
    const g = github({ pulls: [pull({ mergeable: false })], comments: [bot(1, comment(A, [CONFLICT]))] });
    g.run();
    expect(g.writes).toEqual([]);
  });

  it('deletes an older comment that outlived its replacement', () => {
    const comments = [bot(1, comment(B, [CONFLICT])), bot(2, comment(A, [CONFLICT]))];
    const g = github({ pulls: [pull({ mergeable: false })], comments });
    g.run();
    expect(g.writes).toEqual([{ did: `DELETE repos/${REPO}/issues/comments/1` }]);
    expect(g.say).not.toHaveBeenCalled();
  });

  it('replaces the comment when something new fails, so the thread wakes', () => {
    const g = github({
      pulls: [pull({ mergeable: false })],
      statuses: [status()],
      comments: [bot(4, comment(A, [CONFLICT]))],
    });
    g.run();
    expect(g.writes.map((w) => w.did)).toEqual([POST, `DELETE repos/${REPO}/issues/comments/4`]);
  });

  it('edits the comment when only some of it is fixed, as that needs no thread', () => {
    const both = [CONFLICT, { key: 'check e2e E2E', line: '' }];
    const g = github({ pulls: [pull({ mergeable: false })], comments: [bot(4, comment(A, both))] });
    g.run();
    expect(g.writes).toEqual([{ did: `PATCH repos/${REPO}/issues/comments/4`, body: comment(A, [CONFLICT]) }]);
    expect(g.say).toHaveBeenCalledWith('#7: some of it is fixed, comment edited');
  });

  it('leaves out a failure of under half an hour, until it was told', () => {
    const checks = [check({ completed_at: FRESH })];
    const early = github({ checks });
    early.run();
    expect(early.writes).toEqual([]);
    const again = github({ checks, comments: [bot(4, comment(A, [{ key: 'check e2e E2E', line: '' }]))] });
    again.run();
    expect(again.writes).toEqual([]);
  });

  it("tells of a second workflow's job of the same name", () => {
    const checks = [check(), check({ id: 2, app: { slug: 'other' } })];
    const g = github({ checks, comments: [bot(4, comment(A, [{ key: 'check e2e E2E', line: '' }]))] });
    g.run();
    expect(g.writes.map((w) => w.did)).toEqual([POST, `DELETE repos/${REPO}/issues/comments/4`]);
  });

  it('after a merge, tells of a conflict and reads no more of a PR without one', () => {
    const fine = github({ checks: [check()] });
    fine.run('push');
    expect(fine.writes).toEqual([]);
    const clash = github({ pulls: [pull({ mergeable: false })] });
    clash.run('push');
    expect(clash.writes.map((w) => w.did)).toEqual([POST]);
  });

  it('deletes the comment once nothing is wrong, and only its own', () => {
    const body = comment(A, [CONFLICT]);
    const g = github({ comments: [bot(4, body), bot(5, body, 'someone'), bot(6, `> ${body}`)] });
    g.run();
    expect(g.writes).toEqual([{ did: `DELETE repos/${REPO}/issues/comments/4` }]);
    expect(g.say).toHaveBeenCalledWith('#7: nothing is wrong now, comment deleted');
  });

  it('reads a PR again when GitHub had not yet worked out whether it conflicts', () => {
    const g = github({ reads: [pull({ mergeable: null }), pull({ mergeable: false })] });
    g.run();
    expect(g.writes.map((w) => w.did)).toEqual([POST]);
  });

  it('reads a PR once when GitHub had the answer', () => {
    const g = github({ reads: [pull(), pull({ mergeable: false })] });
    g.run();
    expect(g.writes).toEqual([]);
  });

  it("leaves a PR, and its comment, while GitHub hasn't worked out the conflict", () => {
    const comments = [bot(4, comment(A, [CONFLICT]))];
    const g = github({ reads: [pull({ mergeable: null })], checks: [check()], comments });
    g.run();
    expect(g.writes).toEqual([]);
  });

  it.each([
    ["a bot's PR", { user: { type: 'Bot' } }],
    ["the sync's PR, under a person's name", { head: { ...pull().head, ref: 'bot/sync-files' } }],
    ["the audit's PR, under a person's name", { head: { ...pull().head, ref: 'autofix/deps' } }],
    ["a fork's PR", { head: { ...pull().head, repo: { full_name: 'x/r' } } }],
    ['a PR whose fork is gone', { head: { ...pull().head, repo: null } }],
  ])('passes over %s', (_, over) => {
    const g = github({ pulls: [pull({ mergeable: false, ...over })] });
    g.run();
    expect(g.writes).toEqual([]);
  });

  it('says so when only the second read of a PR fails', () => {
    const g = github({ reads: [pull({ mergeable: null }), new Error('HTTP 502')] });
    expect(g.run()).toBe(1);
    expect(g.say).toHaveBeenCalledWith("::warning::red-prs: #7 couldn't be read: HTTP 502");
  });

  it('goes on after a PR that would not load, and says the look was not whole', () => {
    const g = github({
      pulls: [pull({ number: 6 }), pull({ mergeable: false })],
      reads: [pull({ mergeable: false })],
      broken: 6,
    });
    expect(g.run()).toBe(1);
    expect(g.writes.map((w) => w.did)).toEqual([POST]);
    expect(g.say).toHaveBeenCalledWith("::warning::red-prs: #6 couldn't be read: HTTP 502");
  });
});

describe('asApp', () => {
  it('reads all but the checks with the token, and writes as the job', () => {
    const api = vi.fn<Api>();
    const calls = [
      ['GET', 'repos/o/r/pulls/7'],
      ['GET', 'repos/o/r/commits/a/check-runs?per_page=100'],
      ['POST', 'repos/o/r/issues/7/comments'],
    ];
    for (const token of ['app', '']) for (const [method, route] of calls) asApp(api, token)(method, route, { x: 1 });
    expect(api.mock.calls.map((c) => c[3])).toEqual([{ token: 'app' }, ...Array.from({ length: 5 })]);
    expect(api).toHaveBeenLastCalledWith('POST', 'repos/o/r/issues/7/comments', { x: 1 }, undefined);
  });
});

describe('as a script', () => {
  it('runs only when asked, and fails when the PRs could not be read', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    await importOnly('red-prs/alert.ts');
    expect(log).not.toHaveBeenCalled();
    expect(await runAsScript('red-prs/alert.ts', [], { GITHUB_REPOSITORY: REPO, PATH: '' })).toBe(1);
    expect(log).toHaveBeenCalledWith(expect.stringContaining("::warning::red-prs: the open PRs couldn't be read"));
  });
});
