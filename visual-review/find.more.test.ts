import { existsSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { downloadShots, mockupIssue, ownEdit, targets } from './find.ts';

const REPO = 'jbhirsh/app';
const HEAD = 'a'.repeat(40);
const MAIN = 'm'.repeat(40);
const own = { full_name: REPO };
const api = (routes: Record<string, unknown>) => (method: string, route: string) => {
  const key = `${method} ${route}`;
  if (!(key in routes)) throw new Error(`unexpected ${key}`);
  return routes[key];
};
const runs = (sha: string) =>
  `GET repos/${REPO}/actions/workflows/visual.yml/runs?event=pull_request&head_sha=${sha}&status=completed&per_page=10`;
const dispatched = `GET repos/${REPO}/actions/workflows/visual.yml/runs?event=workflow_dispatch&head_sha=${MAIN}&status=completed&per_page=20`;
const open = `GET repos/${REPO}/pulls?state=open&base=main&per_page=100&page=1`;
const statuses = (sha: string) => `GET repos/${REPO}/commits/${sha}/statuses?per_page=100&page=1`;

/** Run 12's shots are no mockup's, 14 took none, 15 can't be read; every other is #9's. */
function ev(
  payload: Record<string, unknown>,
  routes: Record<string, unknown>,
  name = 'workflow_run',
) {
  const logs: string[] = [];
  const asked: number[] = [];
  return {
    logs,
    asked,
    input: {
      name,
      payload,
      repo: REPO,
      main: 'main',
      workflow: 'visual.yml',
      api: api(routes),
      log: (l: string) => logs.push(l),
      mockupIssue: (run: number) => {
        asked.push(run);
        if (run === 15) throw new Error('bad manifest');
        return run === 12 ? null : run === 14 ? ('none' as const) : 9;
      },
    },
  };
}
const wr = (over: Record<string, unknown>) => ({
  workflow_run: {
    id: 11,
    event: 'pull_request',
    head_sha: HEAD,
    head_branch: 'x',
    path: '.github/workflows/visual.yml',
    ...over,
  },
});
const pr = { number: 5, state: 'open', head: { sha: HEAD, repo: own }, base: { ref: 'main' } };

describe('downloadShots', () => {
  it('downloads when only some of the artifacts have expired', () => {
    const calls: string[][] = [];
    const got = downloadShots({
      api: api({
        [`GET repos/${REPO}/actions/runs/3/artifacts?name=visual-shots&per_page=100&page=1`]: {
          artifacts: [{ expired: true }, { expired: false }],
        },
      }),
      gh: (a) => (calls.push(a), ''),
      repo: REPO,
      runId: 3,
      dir: '/d',
    });
    expect(got).toBe('ok');
    expect(calls).toHaveLength(1);
  });
});

describe('ownEdit: what is not the upload', () => {
  const body = (b: unknown) => ({ pull_request: { body: b } });
  it('is only an edit event, whatever else it carries', () => {
    for (const action of ['opened', 'synchronize', 'auto_merge_enabled', undefined])
      expect(ownEdit({ action, changes: { body: { from: 'x' } }, ...body('x') })).toBe(false);
    expect(ownEdit({ action: 'edited', changes: { body: { from: 'x' } }, ...body('x') })).toBe(
      true,
    );
  });
  it('is no upload when a description is not text at either end', () => {
    expect(ownEdit({ action: 'edited', changes: { body: { from: 5 } }, ...body('x') })).toBe(false);
    expect(ownEdit({ action: 'edited', changes: { body: { from: 'x' } }, ...body(5) })).toBe(false);
    expect(ownEdit({ action: 'edited', changes: { body: { from: 5 } }, ...body(5) })).toBe(false);
    expect(ownEdit({ action: 'edited', changes: { body: { from: null } }, ...body(null) })).toBe(
      true,
    );
  });
});

describe('targets: PR events', () => {
  it('finds nothing, and does not throw, for a PR whose head repo is gone or with no base', () => {
    const noRepo = { ...pr, head: { sha: HEAD, repo: null } };
    expect(targets(ev({ pull_request: noRepo }, {}, 'pull_request_target').input)).toEqual([]);
    const noBase = { ...pr, base: undefined };
    expect(targets(ev({ pull_request: noBase }, {}, 'pull_request').input)).toEqual([]);
  });

  it('says why a PR is not reviewed, and for which', () => {
    const upload = ev(
      {
        action: 'edited',
        changes: { body: { from: 'a' } },
        pull_request: { ...pr, body: 'a' },
      },
      {},
      'pull_request',
    );
    expect(targets(upload.input)).toEqual([]);
    expect(upload.logs).toEqual(["#5: only visual review's own block changed: nothing to review"]);
    const early = ev({ pull_request: pr }, { [runs(HEAD)]: { workflow_runs: [] } }, 'pull_request');
    expect(targets(early.input)).toEqual([]);
    expect(early.logs).toEqual([
      '#5: no finished screenshot run on aaaaaaa yet; its finish starts a review',
    ]);
  });

  it('says why a run by hand leads nowhere', () => {
    const dispatch = (id: number, event = 'workflow_dispatch', head_sha = MAIN) =>
      ev(wr({ id, event, head_branch: 'main', head_sha }), {});
    const none = dispatch(14);
    expect(targets(none.input)).toEqual([]);
    expect(none.logs).toEqual(['run 14: a run by hand that took no shots: nothing to do']);
  });

  it('says why a run of a PR with a moved head or none is passed over', () => {
    const moved = ev(wr({}), {
      [`GET repos/${REPO}/commits/${HEAD}/pulls?per_page=100`]: [
        { ...pr, head: { sha: 'b'.repeat(40), repo: own } },
      ],
    });
    expect(targets(moved.input)).toEqual([]);
    expect(moved.logs).toEqual(["#5's head has moved on from aaaaaaa"]);
    const base = ev(wr({}), {
      [`GET repos/${REPO}/commits/${HEAD}/pulls?per_page=100`]: [{ ...pr, base: undefined }],
    });
    expect(targets(base.input)).toEqual([]);
  });
});

describe("targets: settling main's shots", () => {
  const settle = (id: number, routes: Record<string, unknown>) =>
    ev(wr({ id, event: 'workflow_dispatch', head_branch: 'main', head_sha: MAIN }), routes);
  const waiting = {
    state: 'pending',
    description: "Waiting for main's screenshots of mmmmmmm",
    creator: { login: 'github-actions[bot]' },
  };

  it('logs a run by hand on main that is no mockup, and never asks about its own run again', () => {
    const t = settle(12, {
      [open]: [],
      [dispatched]: { workflow_runs: [{ id: 12 }, { id: 30 }] },
    });
    expect(targets(t.input)).toEqual([{ kind: 'issue', number: 9, run: 30 }]);
    expect(t.logs).toEqual(["run 12: a run by hand on main that is no mockup: main's shots"]);
    expect(t.asked).toEqual([12, 30]);
  });

  it('settles a mockup that took no shots or cannot be read by doing nothing for it', () => {
    const t = settle(12, {
      [open]: [],
      [dispatched]: { workflow_runs: [{ id: 14 }, { id: 15 }, { id: 30 }] },
    });
    expect(targets(t.input)).toEqual([{ kind: 'issue', number: 9, run: 30 }]);
    expect(t.logs).toEqual([
      "run 12: a run by hand on main that is no mockup: main's shots",
      'run 14: a run by hand that is no mockup: nothing to do',
      "::warning::run 15: its shots' manifest couldn't be read (bad manifest): no mockup review",
    ]);
  });

  it('settles with no list of mockup runs at all, and skips a PR whose head repo is gone', () => {
    const t = settle(12, {
      [open]: [
        { number: 6, head: { sha: 'b'.repeat(40), repo: null }, base: { ref: 'main' } },
        { number: 5, head: { sha: HEAD, repo: own }, base: { ref: 'main' } },
      ],
      [statuses(HEAD)]: [{ id: 1, context: 'Visual changes', ...waiting }],
      [runs(HEAD)]: { workflow_runs: [{ id: 21 }] },
      [dispatched]: {},
    });
    expect(targets(t.input)).toEqual([{ kind: 'pr', number: 5, run: 21 }]);
    expect(t.asked).toEqual([12]);
  });
});

describe('mockupIssue: its scratch folder', () => {
  const art = `GET repos/${REPO}/actions/runs/3/artifacts?name=visual-shots&per_page=100&page=1`;
  const routes = api({ [art]: { artifacts: [{ expired: false }] } });

  it('is gone afterwards, whether the manifest was read or not', () => {
    const dirs: string[] = [];
    const good = (args: string[]) => {
      const dir = args[args.indexOf('--dir') + 1];
      dirs.push(dir);
      writeFileSync(
        path.join(dir, 'visual-shots.json'),
        JSON.stringify({
          version: 1,
          sha: HEAD,
          base: HEAD,
          event: 'workflow_dispatch',
          mockupIssue: 9,
        }),
      );
      return '';
    };
    expect(mockupIssue({ api: routes, gh: good, repo: REPO, run: 3 })).toBe(9);
    const bad = (args: string[]) => {
      dirs.push(args[args.indexOf('--dir') + 1]);
      return '';
    };
    expect(() => mockupIssue({ api: routes, gh: bad, repo: REPO, run: 3 })).toThrow();
    expect(dirs).toHaveLength(2);
    for (const d of dirs) expect(existsSync(d)).toBe(false);
  });
});
