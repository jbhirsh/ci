import { afterEach, describe, expect, it, vi } from 'vitest';
import { cancelOlder, main } from './cancel.ts';
import type { Api } from '../lib/comment.ts';

const REPO = 'jbhirsh/BoardGames';
const [NEW, OLD] = ['a'.repeat(40), 'b'.repeat(40)];
const ENV = { REPO, PR: '7', BEFORE: OLD, GITHUB_RUN_ID: '100' };
const PULL = `GET repos/${REPO}/pulls/7`;
const OTHERS = `GET repos/${REPO}/pulls?state=open&head=jbhirsh%3Aclaude%2Fx`;
const BRANCH = `GET repos/${REPO}/actions/runs?branch=claude%2Fx&per_page=100`;
const CODEQL = `GET repos/${REPO}/actions/runs?branch=refs%2Fpull%2F7%2Fhead&per_page=100`;
const bySha = (sha: string) => `GET repos/${REPO}/actions/runs?head_sha=${sha}&per_page=100`;
const post = (id: number, how = 'cancel') => `POST repos/${REPO}/actions/runs/${id}/${how}`;

afterEach(() => {
  vi.restoreAllMocks();
});

const CLOSED = '2026-12-26T12:00:00Z';

const run = (id: number, head_sha = OLD, event = 'pull_request', status = 'queued', pr = 7) => ({
  created_at: '2026-12-26T11:59:59Z',
  id,
  event,
  status,
  head_sha,
  display_title: `Visual shots · PR #${pr}`,
});

type Fake = {
  state?: string;
  from?: string | null;
  ref?: string;
  others?: unknown[];
  runs?: (ReturnType<typeof run> & { path?: string; conclusion?: string | null; head_branch?: string })[];
  /** runs that can't be deleted */
  gone?: number[];
  smoke?: ReturnType<typeof run>[];
  codeql?: (ReturnType<typeof run> & { head_branch: string })[];
  refused?: number[];
  pushed?: string;
  /** Waiting follow-up runs, by workflow file. */
  follow?: Record<string, { id: number; display_title: string; status: string }[]>;
  /** The PRs at a commit. */
  atSha?: unknown[];
  /** How the commit compares with main. */
  compare?: string;
};

function fake(options: Fake) {
  const {
    state = 'open',
    from = REPO,
    ref = 'claude/x',
    others = [],
    runs = [],
    smoke = [],
    codeql = [],
    refused = [],
  } = options;
  let reads = 0;
  const calls: string[] = [];
  const followCalls: string[] = [];
  const followed = (route: string) => {
    followCalls.push(route);
    const [, workflow, status] = /workflows\/([^/]+)\/runs\?status=(\w+)/.exec(route)!;
    return { workflow_runs: (options.follow?.[workflow] ?? []).filter((r) => r.status === status) };
  };
  const thePull = () => {
    const repo = from === null ? null : { full_name: from, default_branch: 'main' };
    const sha = reads++ > 0 && options.pushed ? options.pushed : NEW;
    return { state, closed_at: state === 'open' ? null : CLOSED, head: { sha, ref, repo } };
  };
  const listed = (route: string) => {
    const byRef = route.includes('refs%2Fpull') ? codeql : runs;
    return { workflow_runs: route.includes('head_sha') ? smoke : byRef };
  };
  const cancelled = (method: string, route: string) => {
    if (method === 'DELETE' && options.gone?.some((id) => route.endsWith(`/runs/${id}`))) throw new Error('gone');
    if (refused.some((id) => route.includes(`/runs/${id}/`))) throw new Error('refused');
    return null;
  };
  const api: Api = (method, route) => {
    if (route.includes('/commits/')) return options.atSha ?? [];
    if (route.includes('/compare/')) return { status: options.compare ?? 'diverged' };
    if (route.includes('/actions/workflows/')) return followed(route);
    calls.push(`${method} ${route}`);
    if (route === `repos/${REPO}/pulls/7`) return thePull();
    if (route.includes('pulls?')) return others;
    return method === 'GET' ? listed(route) : cancelled(method, route);
  };
  const said: string[] = [];
  const go = (env: Record<string, string | undefined> = ENV) => cancelOlder(env, api, (line) => said.push(line));
  return { api, calls, followCalls, said, go };
}

const posts = (calls: string[]) => calls.filter((call) => call.startsWith('POST'));

describe('cancelOlder', () => {
  it("cancels only an open PR's unfinished runs on older commits", () => {
    const f = fake({
      runs: [
        run(1),
        run(2, NEW),
        run(3, OLD, 'pull_request', 'completed'),
        run(4, OLD, 'push'),
        run(5, OLD, 'schedule'),
        run(6, OLD, 'workflow_run'),
        run(7, OLD, 'workflow_dispatch', 'in_progress'),
        run(8, OLD, 'workflow_dispatch', 'queued', 70),
        run(100),
      ],
      smoke: [run(1), run(9, OLD, 'deployment_status')],
    });
    f.go();
    expect(f.calls).toEqual([PULL, BRANCH, CODEQL, bySha(OLD), PULL, post(1), post(7, 'force-cancel'), post(9)]);
    expect(f.said[0]).toBe('Cancelled run 1 (bbbbbbb).');
  });

  it("leaves an open PR's screenshots to visual-shots/start, and not a closed one's", () => {
    const shots = { ...run(1, OLD, 'workflow_dispatch'), path: '.github/workflows/visual-shots.yml' };
    const gif = { ...run(2, OLD, 'workflow_dispatch'), path: '.github/workflows/pr-gif.yml' };
    const open = fake({ runs: [shots, gif] });
    open.go();
    expect(posts(open.calls)).toEqual([post(2, 'force-cancel')]);
    const closed = fake({ state: 'closed', runs: [shots, gif] });
    closed.go();
    expect(posts(closed.calls)).toEqual([post(1, 'force-cancel'), post(2, 'force-cancel')]);
  });

  it("deletes a push's finished pr-close.yml run, whose line the PR would show", () => {
    const done = {
      ...run(1, NEW, 'push', 'completed'),
      path: '.github/workflows/pr-close.yml',
      conclusion: 'skipped',
      head_branch: 'claude/x',
    };
    const f = fake({
      runs: [
        done,
        { ...done, id: 2, head_sha: OLD },
        { ...done, id: 3, status: 'queued', conclusion: null },
        { ...done, id: 4, event: 'pull_request' },
        { ...done, id: 5, path: '.github/workflows/ci.yml' },
        { ...done, id: 6, conclusion: 'success' },
        { ...done, id: 7, head_branch: 'claude/y' },
      ],
      gone: [1],
    });
    f.go();
    expect(f.calls.filter((call) => call.startsWith('DELETE'))).toEqual(
      [1, 2].map((id) => `DELETE repos/${REPO}/actions/runs/${id}`),
    );
    expect(posts(f.calls)).toEqual([]);
    expect(f.said).toEqual(["::notice::cancel-older: run 1 wasn't deleted: gone"]);
  });

  it('asks for no commit when the event names none', () => {
    const f = fake({ runs: [run(1)] });
    f.go({ ...ENV, BEFORE: '' });
    expect(f.calls).toEqual([PULL, BRANCH, CODEQL, PULL, post(1)]);
  });

  it('cancels every run once the PR is closed, its latest commit included', () => {
    const f = fake({ state: 'closed', runs: [run(1), run(2, NEW)] });
    f.go();
    expect(f.calls).toEqual([PULL, OTHERS, BRANCH, CODEQL, bySha(NEW), PULL, post(1), post(2)]);
  });

  it('keeps the runs a close starts, and any later one', () => {
    const later = { ...run(2, NEW), created_at: CLOSED };
    const f = fake({ state: 'closed', runs: [later, { ...run(3), created_at: '2026-12-26T13:00:00Z' }] });
    f.go();
    expect(posts(f.calls)).toEqual([]);
  });

  it("keeps a commit's runs pushed while it was listing", () => {
    const pushed = 'c'.repeat(40);
    const f = fake({ pushed, runs: [run(1), run(2, pushed)] });
    f.go();
    expect(posts(f.calls)).toEqual([post(1)]);
  });

  it('keeps them all when another open PR uses the branch', () => {
    const f = fake({ state: 'closed', others: [{}], runs: [run(1)] });
    f.go();
    expect(f.calls).toEqual([PULL, OTHERS]);
    expect(f.said).toEqual(['Kept every run: another open PR uses claude/x.']);
  });

  it.each([{ from: 'someone/BoardGames' }, { from: null }, { ref: 'main' }])(
    "leaves a fork's or the default branch's runs alone (%o)",
    (o) => {
      const f = fake({ ...o, state: 'closed', runs: [run(1)] });
      f.go();
      expect(f.calls).toEqual([PULL]);
    },
  );

  it('goes on past a run it cannot cancel', () => {
    const f = fake({ runs: [run(1), run(2)], refused: [1] });
    f.go();
    expect(posts(f.calls)).toEqual([post(1), post(2)]);
    expect(f.said).toEqual(["::notice::cancel-older: run 1 wasn't cancelled: refused", 'Cancelled run 2 (bbbbbbb).']);
  });
});

describe("CodeQL's runs, under the PR's own ref", () => {
  const scan = (id: number, head_sha = OLD, head_branch = 'refs/pull/7/head') => ({
    ...run(id, head_sha, 'dynamic'),
    head_branch,
  });

  it("cancels an older commit's, never the head's or another ref's", () => {
    const f = fake({ codeql: [scan(41), scan(42, NEW), scan(43, OLD, 'refs/pull/8/head')] });
    f.go();
    expect(f.calls).toContain(CODEQL);
    expect(posts(f.calls)).toEqual([post(41)]);
  });

  it('still cancels the rest when they cannot be listed', () => {
    const f = fake({ runs: [run(1)] });
    const api: Api = (method, route) => {
      if (route.includes('refs%2Fpull')) throw new Error('Bad Gateway');
      return f.api(method, route);
    };
    cancelOlder(ENV, api, (line) => f.said.push(line));
    expect(posts(f.calls)).toEqual([post(1)]);
    expect(f.said[0]).toBe("::notice::cancel-older: CodeQL's runs weren't listed: Bad Gateway");
  });
});

describe('the follow-up runs GitHub files under main', () => {
  const at = (id: number, sha: string, status = 'pending') => ({ id, status, display_title: `Visual review · ${sha}` });
  const follow = {
    'visual-review.yml': [at(11, OLD), at(12, NEW), at(13, OLD, 'queued'), at(14, OLD, 'in_progress')],
  };

  it("cancels a replaced commit's waiting ones, never the head's or a running one", () => {
    const f = fake({ follow });
    f.go();
    expect(posts(f.calls)).toEqual([post(13), post(11)]);
  });

  it("cancels the head's once the PR is closed", () => {
    const f = fake({ state: 'closed', follow });
    f.go();
    expect(posts(f.calls)).toEqual([post(12)]);
  });

  it('counts no PR but another open one at that commit', () => {
    const atSha = [
      { number: 7, state: 'open', head: { sha: OLD } },
      { number: 8, state: 'closed', head: { sha: OLD } },
      { number: 9, state: 'open', head: { sha: NEW } },
    ];
    const f = fake({ follow, atSha });
    f.go();
    expect(posts(f.calls)).toEqual([post(13), post(11)]);
  });

  it('asks for none when the event replaced nothing', () => {
    const f = fake({ follow });
    f.go({ ...ENV, BEFORE: NEW });
    expect(f.followCalls).toEqual([]);
  });

  it('passes by a run with no title, and says what it cancelled', () => {
    const untitled = { id: 31, status: 'pending', display_title: null as unknown as string };
    const f = fake({ follow: { 'visual-review.yml': [untitled, at(11, OLD)] } });
    f.go();
    expect(posts(f.calls)).toEqual([post(11)]);
    expect(f.said).toEqual(['Cancelled visual-review.yml run 11 (bbbbbbb).']);
  });

  it('keeps them when another open PR is at that commit', () => {
    const f = fake({ follow, atSha: [{ number: 8, state: 'open', head: { sha: OLD } }] });
    f.go();
    expect(posts(f.calls)).toEqual([]);
  });

  it.each(['behind', 'identical'])('keeps them when the commit is on main (%s)', (compare) => {
    const f = fake({ follow, compare });
    f.go();
    expect(posts(f.calls)).toEqual([]);
  });

  it("finds a replaced commit by the PR's runs when the event names none", () => {
    const f = fake({ follow, runs: [run(1, OLD, 'pull_request', 'completed')] });
    f.go({ ...ENV, BEFORE: '' });
    expect(posts(f.calls)).toEqual([post(13), post(11)]);
  });

  it('asks for none when no commit was replaced', () => {
    const f = fake({ follow });
    f.go({ ...ENV, BEFORE: '' });
    expect(f.followCalls).toEqual([]);
  });

  it('goes on past one it cannot cancel', () => {
    const f = fake({ follow, refused: [13] });
    f.go();
    expect(posts(f.calls)).toEqual([post(13), post(11)]);
    expect(f.said[0]).toBe("::notice::cancel-older: run 13 wasn't cancelled: refused");
  });

  it('goes on when a workflow is not in the repository', () => {
    const f = fake({ follow });
    const api: Api = (method, route) => {
      if (route.includes('/visual-review.yml/')) throw new Error('Not Found');
      return f.api(method, route);
    };
    cancelOlder(ENV, api, (line) => f.said.push(line));
    expect(posts(f.calls)).toEqual([]);
    expect(f.said).toEqual(
      ['queued', 'pending'].map(
        (s) => `::notice::cancel-older: visual-review.yml's ${s} runs weren't listed: Not Found`,
      ),
    );
  });
});

describe('main', () => {
  it('prints what was done, and never fails', () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    main(ENV, fake({ runs: [run(1)] }).api);
    main(ENV, () => {
      throw new Error('no PR today');
    });
    expect(log.mock.calls).toEqual([['Cancelled run 1 (bbbbbbb).'], ['::notice::cancel-older: no PR today']]);
  });
});
