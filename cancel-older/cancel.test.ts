import { afterEach, describe, expect, it, vi } from 'vitest';
import { cancelOlder, main } from './cancel.ts';
import { importOnly, runAsScript } from '../lib/test-script.ts';
import type { Api } from '../lib/comment.ts';

const REPO = 'jbhirsh/BoardGames';
const [NEW, OLD] = ['a'.repeat(40), 'b'.repeat(40)];
const ENV = { REPO, PR: '7', BEFORE: OLD, GITHUB_RUN_ID: '100' };
const PULL = `GET repos/${REPO}/pulls/7`;
const OTHERS = `GET repos/${REPO}/pulls?state=open&head=jbhirsh%3Aclaude%2Fx`;
const BRANCH = `GET repos/${REPO}/actions/runs?branch=claude%2Fx&per_page=100`;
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
  runs?: ReturnType<typeof run>[];
  smoke?: ReturnType<typeof run>[];
  refused?: number[];
  pushed?: string;
};

function fake(options: Fake) {
  const { state = 'open', from = REPO, ref = 'claude/x', others = [], runs = [], smoke = [], refused = [] } = options;
  let reads = 0;
  const calls: string[] = [];
  const api: Api = (method, route) => {
    calls.push(`${method} ${route}`);
    if (route === `repos/${REPO}/pulls/7`) {
      const repo = from === null ? null : { full_name: from, default_branch: 'main' };
      const sha = reads++ > 0 && options.pushed ? options.pushed : NEW;
      return { state, closed_at: state === 'open' ? null : CLOSED, head: { sha, ref, repo } };
    }
    if (route.includes('pulls?')) return others;
    if (method === 'GET') return { workflow_runs: route.includes('head_sha') ? smoke : runs };
    if (refused.some((id) => route.includes(`/runs/${id}/`))) throw new Error('refused');
    return null;
  };
  const said: string[] = [];
  const go = (env: Record<string, string | undefined> = ENV) => cancelOlder(env, api, (line) => said.push(line));
  return { api, calls, said, go };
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
    expect(f.calls).toEqual([PULL, BRANCH, bySha(OLD), PULL, post(1), post(7, 'force-cancel'), post(9)]);
    expect(f.said[0]).toBe('Cancelled run 1 (bbbbbbb).');
  });

  it('asks for no commit when the event names none', () => {
    const f = fake({ runs: [run(1)] });
    f.go({ ...ENV, BEFORE: '' });
    expect(f.calls).toEqual([PULL, BRANCH, PULL, post(1)]);
  });

  it('cancels every run once the PR is closed, its latest commit included', () => {
    const f = fake({ state: 'closed', runs: [run(1), run(2, NEW)] });
    f.go();
    expect(f.calls).toEqual([PULL, OTHERS, BRANCH, bySha(NEW), PULL, post(1), post(2)]);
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

describe('main', () => {
  it('prints what was done, and never fails', () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    main(ENV, fake({ runs: [run(1)] }).api);
    main(ENV, () => {
      throw new Error('no PR today');
    });
    expect(log.mock.calls).toEqual([['Cancelled run 1 (bbbbbbb).'], ['::notice::cancel-older: no PR today']]);
  });

  it('runs as a script, and not on import', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    await importOnly('cancel-older/cancel.ts');
    expect(log).not.toHaveBeenCalled();
    await runAsScript('cancel-older/cancel.ts', [], { ...ENV, PATH: '' });
    expect(log).toHaveBeenCalledWith(expect.stringContaining('::notice::cancel-older:'));
  });
});
