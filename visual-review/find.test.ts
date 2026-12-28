import { describe, expect, it } from 'vitest';
import { downloadShots, isDescriptionRun, latestRun, mockupIssue, ownEdit, targets, tickEdit } from './find.ts';

const REPO = 'jbhirsh/app';
const HEAD = 'a'.repeat(40);
const MAIN = 'm'.repeat(40);
const own = { full_name: REPO };

/**
 * A fake API answering by "METHOD route".
 */
const api = (routes: Record<string, unknown>) => (method: string, route: string) => {
  const key = `${method} ${route}`;
  if (route.includes('/rules/branches/')) return [];
  if (!(key in routes)) throw new Error(`unexpected ${key}`);
  return routes[key];
};
const runs = (sha: string) =>
  `GET repos/${REPO}/actions/workflows/visual.yml/runs?head_sha=${sha}&status=completed&per_page=20`;
const pulls = `GET repos/${REPO}/commits/${HEAD}/pulls?per_page=100`;
const event = (payload: Record<string, unknown>, routes: Record<string, unknown> = {}, name = 'workflow_run') => ({
  name,
  payload,
  repo: REPO,
  main: 'main',
  workflow: 'visual.yml',
  api: api(routes),
  log: () => {},
  // Run 12's shots are no mockup's, run 14 took none; every other run by
  // hand's are #9's.
  mockupIssue: (run: number) => (run === 12 ? null : run === 14 ? ('none' as const) : 9),
});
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

describe('targets', () => {
  it("reviews a PR's own screenshot run", () => {
    const got = targets(
      event(wr({}), {
        [pulls]: [{ number: 5, state: 'open', head: { sha: HEAD, repo: own }, base: { ref: 'main' } }],
      }),
    );
    expect(got).toEqual([{ kind: 'pr', number: 5, run: 11 }]);
  });

  it("reviews a run a PR's job started by hand, and no other run by hand off main", () => {
    const routes = { [pulls]: [{ number: 5, state: 'open', head: { sha: HEAD, repo: own }, base: { ref: 'main' } }] };
    const started = { event: 'workflow_dispatch', display_title: 'Visual shots · PR #5' };
    expect(targets(event(wr(started), routes))).toEqual([{ kind: 'pr', number: 5, run: 11 }]);
    expect(targets(event(wr({ event: 'workflow_dispatch', display_title: 'Visual shots' }), routes))).toEqual([]);
  });

  it("takes the newest run that is a PR's, never a push or a plain run by hand", () => {
    const list = {
      workflow_runs: [
        { id: 3, event: 'workflow_dispatch', display_title: 'Visual shots · PR #5' },
        { id: 8, event: 'push' },
        { id: 9, event: 'workflow_dispatch', display_title: 'Visual shots' },
      ],
    };
    expect(latestRun(api({ [runs(HEAD)]: list }), REPO, 'visual.yml', HEAD)).toBe(3);
  });

  it("keeps a run by hand on main as main's, whatever its title, and a PR's own run from a branch named main", () => {
    const pr = { number: 5, state: 'open', head: { sha: HEAD, repo: own }, base: { ref: 'main' } };
    expect(targets(event(wr({ head_branch: 'main' }), { [pulls]: [pr] }))).toEqual([
      { kind: 'pr', number: 5, run: 11 },
    ]);
    const byHand = { event: 'workflow_dispatch', head_branch: 'main', display_title: 'Visual shots · PR #5' };
    expect(targets(event(wr(byHand)))).toEqual([{ kind: 'issue', number: 9, run: 11 }]);
  });

  it('reviews a PR again from its newest screenshot run when another workflow (the GIFs) finished', () => {
    const got = targets(
      event(wr({ path: '.github/workflows/pr-gif.yml' }), {
        [pulls]: [{ number: 5, state: 'open', head: { sha: HEAD, repo: own }, base: { ref: 'main' } }],
        [runs(HEAD)]: {
          workflow_runs: [
            { id: 3, event: 'pull_request' },
            { id: 9, event: 'pull_request' },
          ],
        },
      }),
    );
    expect(got).toEqual([{ kind: 'pr', number: 5, run: 9 }]);
  });

  it("ignores the PR's other workflows, which share the GIF bot's name (PR) and call for nothing", () => {
    for (const path of ['.github/workflows/ci.yml', '.github/workflows/pr-screens.yml']) {
      expect(
        targets(
          event(wr({ path }), {
            [pulls]: [{ number: 5, state: 'open', head: { sha: HEAD, repo: own }, base: { ref: 'main' } }],
            [runs(HEAD)]: { workflow_runs: [{ id: 9, event: 'pull_request' }] },
          }),
        ),
        path,
      ).toEqual([]);
    }
  });

  // pr-changes.yml is the tool's file in an app the sync hasn't reached yet.
  it.each(['pr-description.yml', 'pr-changes.yml'])('reviews the head again after %s', (file) => {
    const got = targets(
      event(wr({ path: `.github/workflows/${file}` }), {
        [pulls]: [{ number: 5, state: 'open', head: { sha: HEAD, repo: own }, base: { ref: 'main' } }],
        [runs(HEAD)]: { workflow_runs: [{ id: 9, event: 'pull_request' }] },
      }),
    );
    expect(got).toEqual([{ kind: 'pr', number: 5, run: 9 }]);
  });

  it('finds nothing for a fork, a moved head, or before any screenshot run', () => {
    expect(
      targets(
        event(wr({}), {
          [pulls]: [
            {
              number: 5,
              state: 'open',
              head: { sha: HEAD, repo: { full_name: 'x/y' } },
              base: { ref: 'main' },
            },
          ],
        }),
      ),
    ).toEqual([]);
    expect(
      targets(
        event(wr({ path: '.github/workflows/pr-gif.yml' }), {
          [pulls]: [{ number: 5, state: 'open', head: { sha: HEAD, repo: own }, base: { ref: 'main' } }],
          [runs(HEAD)]: { workflow_runs: [] },
        }),
      ),
    ).toEqual([]);
  });

  it('reviews a PR again when its description or auto-merge changed', () => {
    const got = targets(
      event(
        {
          pull_request: {
            number: 5,
            state: 'open',
            head: { sha: HEAD, repo: own },
            base: { ref: 'main' },
          },
        },
        { [runs(HEAD)]: { workflow_runs: [{ id: 4, event: 'pull_request' }] } },
        'pull_request_target',
      ),
    );
    expect(got).toEqual([{ kind: 'pr', number: 5, run: 4 }]);
    expect(
      targets(
        event(
          {
            pull_request: {
              number: 5,
              state: 'closed',
              head: { sha: HEAD, repo: own },
              base: { ref: 'main' },
            },
          },
          {},
          'pull_request_target',
        ),
      ),
    ).toEqual([]);
  });

  it('reviews a mockup run by hand on main', () => {
    expect(targets(event(wr({ event: 'workflow_dispatch', head_branch: 'main', head_sha: MAIN })))).toEqual([
      { kind: 'issue', number: 9, run: 11 },
    ]);
    const logs: string[] = [];
    const broken = {
      ...event(wr({ id: 13, event: 'workflow_dispatch', head_branch: 'main', head_sha: MAIN })),
      log: (l: string) => logs.push(l),
      mockupIssue: () => {
        throw new Error('no visual-shots.json');
      },
    };
    expect(targets(broken)).toEqual([]);
    expect(logs[0]).toMatch(/run 13: its shots' manifest couldn't be read \(no visual-shots.json\)/);
  });

  it("settles the PRs and mockups waiting on main's shots of a commit", () => {
    const got = targets(
      event(wr({ event: 'push', head_branch: 'main', head_sha: MAIN }), {
        [`GET repos/${REPO}/pulls?state=open&base=main&per_page=100&page=1`]: [
          { number: 5, head: { sha: HEAD, repo: own }, base: { ref: 'main' } },
          { number: 6, head: { sha: 'b'.repeat(40), repo: own } },
          { number: 7, head: { sha: 'c'.repeat(40), repo: { full_name: 'x/y' } } },
        ],
        [`GET repos/${REPO}/commits/${HEAD}/statuses?per_page=100&page=1`]: [
          {
            id: 1,
            context: 'Visual changes',
            state: 'pending',
            description: `Waiting for main's screenshots of mmmmmmm`,
            creator: { login: 'github-actions[bot]' },
          },
        ],
        [`GET repos/${REPO}/commits/${'b'.repeat(40)}/statuses?per_page=100&page=1`]: [
          {
            id: 2,
            context: 'Visual changes',
            state: 'pending',
            description: `Waiting for main's screenshots of mmmmmmm`,
            creator: { login: 'someone' },
          },
        ],
        [runs(HEAD)]: { workflow_runs: [{ id: 21, event: 'pull_request' }] },
        [`GET repos/${REPO}/actions/workflows/visual.yml/runs?event=workflow_dispatch&head_sha=${MAIN}&status=completed&per_page=20`]:
          { workflow_runs: [{ id: 30, event: 'pull_request' }] },
      }),
    );
    expect(got).toEqual([
      { kind: 'pr', number: 5, run: 21 },
      { kind: 'issue', number: 9, run: 30 },
    ]);
  });

  /** The routes of an open PR, #5, whose status is `st`, and no mockups on main's commit. */
  const waitingPr = (st: { state: string; description: string }) => ({
    [`GET repos/${REPO}/pulls?state=open&base=main&per_page=100&page=1`]: [
      { number: 5, head: { sha: HEAD, repo: own }, base: { ref: 'main' } },
    ],
    [`GET repos/${REPO}/commits/${HEAD}/statuses?per_page=100&page=1`]: [
      { id: 1, context: 'Visual changes', ...st, creator: { login: 'github-actions[bot]' } },
    ],
    [runs(HEAD)]: { workflow_runs: [{ id: 21, event: 'pull_request' }] },
    [`GET repos/${REPO}/actions/workflows/visual.yml/runs?event=workflow_dispatch&head_sha=${MAIN}&status=completed&per_page=20`]:
      {
        workflow_runs: [
          { id: 12, event: 'pull_request' },
          { id: 30, event: 'pull_request' },
        ],
      },
  });
  const failed = {
    state: 'failure',
    description:
      "Main has no screenshots of mmmmmmm: run visual.yml by hand (Actions → Run workflow) while main is at mmmmmmm, or update this PR's branch",
  };

  it("settles the PRs and mockups waiting on main's shots when a run by hand on main is no mockup", () => {
    // Run 12's shots name no issue: they're main's.
    const settles = wr({ id: 12, event: 'workflow_dispatch', head_branch: 'main', head_sha: MAIN });
    expect(targets(event(settles, waitingPr(failed)))).toEqual([
      { kind: 'pr', number: 5, run: 21 },
      { kind: 'issue', number: 9, run: 30 },
    ]);
    expect(
      targets(
        event(settles, waitingPr({ state: 'pending', description: "Waiting for main's screenshots of mmmmmmm" })),
      ),
    ).toEqual([
      { kind: 'pr', number: 5, run: 21 },
      { kind: 'issue', number: 9, run: 30 },
    ]);
    // A status about another commit, or a result, isn't settled.
    expect(
      targets(event(settles, waitingPr({ ...failed, description: failed.description.replace('mmmmmmm', 'nnnnnnn') }))),
    ).toEqual([{ kind: 'issue', number: 9, run: 30 }]);
  });

  it("settles a PR that failed for want of main's shots when main's push run finishes", () => {
    expect(targets(event(wr({ event: 'push', head_branch: 'main', head_sha: MAIN }), waitingPr(failed)))).toEqual([
      { kind: 'pr', number: 5, run: 21 },
      { kind: 'issue', number: 9, run: 30 },
    ]);
  });

  it('settles nothing from a mockup, a run by hand that took no shots, or one on another branch', () => {
    expect(
      targets(
        event(wr({ id: 14, event: 'workflow_dispatch', head_branch: 'main', head_sha: MAIN }), waitingPr(failed)),
      ),
    ).toEqual([]);
    // Run 11's shots are #9's mockup: its review alone, though PRs wait.
    expect(
      targets(
        event(wr({ id: 11, event: 'workflow_dispatch', head_branch: 'main', head_sha: MAIN }), waitingPr(failed)),
      ),
    ).toEqual([{ kind: 'issue', number: 9, run: 11 }]);
    expect(
      targets(
        event(wr({ id: 12, event: 'workflow_dispatch', head_branch: 'feature', head_sha: MAIN }), waitingPr(failed)),
      ),
    ).toEqual([]);
  });

  it('reviews a PR stacked on another branch: its table compares with main', () => {
    const into = (ref: string) => ({
      number: 5,
      state: 'open',
      head: { sha: HEAD, repo: own },
      base: { ref },
    });
    expect(targets(event(wr({}), { [pulls]: [into('release')] }))).toEqual([{ kind: 'pr', number: 5, run: 11 }]);
  });

  it('ignores runs elsewhere, and refuses an event it was not made for', () => {
    expect(targets(event(wr({ event: 'push', head_branch: 'feature' })))).toEqual([]);
    expect(targets(event(wr({ event: 'schedule', head_branch: 'main' })))).toEqual([]);
    expect(() => targets(event({}, {}, 'push'))).toThrow(/doesn't run on push/);
  });
});

describe('ownEdit', () => {
  const block = (inner: string) => `<!-- describe:visual-review -->\n${inner}\n<!-- /describe:visual-review -->`;
  const slot = (state: string, inner: string) =>
    `<!-- describe:visual-review:${state} -->\n${inner}\n<!-- /describe:visual-review:${state} -->`;
  /**
   * An edited event's payload.
   */
  const edit = (from: string, to: string, more: Record<string, unknown> = {}) => ({
    action: 'edited',
    changes: { body: { from } },
    pull_request: { body: to },
    ...more,
  });
  const before = `Goal.\n\n${slot('trips', 'old T')}\n\n${block('old table')}\n`;

  it("is the upload's: only the block's or a slot's contents changed, or the block came", () => {
    expect(ownEdit(edit(before, before.replace('old table', 'staged pictures')))).toBe(true);
    expect(ownEdit(edit(before, before.replace('old T', 'new T')))).toBe(true);
    // An empty description comes as null.
    expect(ownEdit(edit(null as never, block('pictures')))).toBe(true);
    // The first upload adds the block at the end.
    expect(ownEdit(edit('Goal.\n', `Goal.\n\n${block('pictures')}\n`))).toBe(true);
  });

  it("is an author's for any other edit, a retarget, a title edit and an auto-merge event", () => {
    expect(ownEdit(edit(before, before.replace('Goal.', 'Goal, edited.')))).toBe(false);
    // A slot added, or removed, must be reviewed so it fills.
    expect(ownEdit(edit(before, `${before}\n${slot('cards', '')}`))).toBe(false);
    expect(ownEdit(edit(before, before.replace(slot('trips', 'old T'), '')))).toBe(false);
    expect(ownEdit(edit(before, before, { changes: { body: { from: before }, base: {} } }))).toBe(false);
    expect(ownEdit({ action: 'edited', changes: { title: { from: 'x' } }, pull_request: {} })).toBe(false);
    expect(ownEdit({ action: 'auto_merge_enabled', pull_request: { body: before } })).toBe(false);
    expect(ownEdit(edit(before, null as unknown as string))).toBe(false);
  });

  it("makes targets review nothing for the upload, and the PR for an author's edit", () => {
    const pr = { number: 5, state: 'open', head: { sha: HEAD, repo: own }, base: { ref: 'main' } };
    const routes = { [runs(HEAD)]: { workflow_runs: [{ id: 4, event: 'pull_request' }] } };
    const upload = {
      ...edit(before, before.replace('old table', 'new')),
      pull_request: { ...pr, body: before.replace('old table', 'new') },
    };
    expect(targets(event(upload, routes, 'pull_request_target'))).toEqual([]);
    const theirs = { ...edit(before, 'x'), pull_request: { ...pr, body: 'x' } };
    expect(targets(event(theirs, routes, 'pull_request_target'))).toEqual([{ kind: 'pr', number: 5, run: 4 }]);
  });

  it('treats a pull_request event as the pull_request_target one it replaced (ci#230)', () => {
    const pr = { number: 5, state: 'open', head: { sha: HEAD, repo: own }, base: { ref: 'main' } };
    const routes = { [runs(HEAD)]: { workflow_runs: [{ id: 4, event: 'pull_request' }] } };
    const theirs = { ...edit(before, 'x'), pull_request: { ...pr, body: 'x' } };
    expect(targets(event(theirs, routes, 'pull_request'))).toEqual([{ kind: 'pr', number: 5, run: 4 }]);
  });
});

describe('downloadShots and mockupIssue', () => {
  const art = (id: number) => `GET repos/${REPO}/actions/runs/${id}/artifacts?name=visual-shots&per_page=100&page=1`;
  const routes = api({
    [art(1)]: { artifacts: [] },
    [art(2)]: { artifacts: [{ expired: true }] },
    [art(3)]: { artifacts: [{ expired: false }] },
  });

  it('says none or expired, and downloads with gh otherwise, letting a failure throw', () => {
    const calls: string[][] = [];
    const gh = (args: string[]) => {
      calls.push(args);
      return '';
    };
    expect(downloadShots({ api: routes, gh, repo: REPO, runId: 1, dir: '/d' })).toBe('none');
    expect(downloadShots({ api: routes, gh, repo: REPO, runId: 2, dir: '/d' })).toBe('expired');
    expect(downloadShots({ api: routes, gh, repo: REPO, runId: 3, dir: '/d' })).toBe('ok');
    expect(calls).toEqual([['run', 'download', '3', '--repo', REPO, '--name', 'visual-shots', '--dir', '/d']]);
    const failing = () => {
      throw new Error('HTTP 502');
    };
    expect(() => downloadShots({ api: routes, gh: failing, repo: REPO, runId: 3, dir: '/d' })).toThrow(/502/);
  });

  it("reads a mockup's issue from its shots' manifest, null from main's, and 'none' without shots", async () => {
    const { writeFileSync } = await import('node:fs');
    const path = await import('node:path');
    const manifest = {
      version: 1,
      sha: HEAD,
      base: HEAD,
      event: 'workflow_dispatch',
      mockupIssue: 9 as number | null,
    };
    const gh = (args: string[]) => {
      writeFileSync(path.join(args[args.indexOf('--dir') + 1], 'visual-shots.json'), JSON.stringify(manifest));
      return '';
    };
    expect(mockupIssue({ api: routes, gh, repo: REPO, run: 3 })).toBe(9);
    manifest.mockupIssue = null;
    expect(mockupIssue({ api: routes, gh, repo: REPO, run: 3 })).toBeNull();
    expect(mockupIssue({ api: routes, gh, repo: REPO, run: 1 })).toBe('none');
    expect(() => mockupIssue({ api: routes, gh, repo: REPO, run: 2 })).toThrow(/expired/);
  });
});

describe('latestRun', () => {
  it('is null with no finished run', () => {
    expect(latestRun(api({ [runs(HEAD)]: { workflow_runs: [] } }), REPO, 'visual.yml', HEAD)).toBeNull();
  });
});

const WAITING = `GET repos/${REPO}/actions/workflows/visual.yml/runs?event=workflow_dispatch&head_sha=${HEAD}&status=completed&per_page=20`;

describe('main', () => {
  it("reads the event and the app's settings, and writes the matrix", async () => {
    const { mkdirSync, mkdtempSync, readFileSync, writeFileSync } = await import('node:fs');
    const { tmpdir } = await import('node:os');
    const path = await import('node:path');
    const { main } = await import('./find.ts');
    const root = mkdtempSync(path.join(tmpdir(), 'app-'));
    mkdirSync(path.join(root, '.github'));
    writeFileSync(
      path.join(root, '.github/ci.json'),
      JSON.stringify({ 'visual-review': { workflow: 'visual.yml', job: 'v', folders: ['f'] } }),
    );
    const file = path.join(root, 'event.json');
    writeFileSync(file, JSON.stringify(wr({ event: 'workflow_dispatch', head_branch: 'main' })));
    process.env.APP_ROOT = root;
    try {
      expect(
        main(
          { GITHUB_EVENT_PATH: file, GITHUB_EVENT_NAME: 'workflow_run', GITHUB_REPOSITORY: REPO },
          api({
            [`GET repos/${REPO}/actions/runs/11/artifacts?name=visual-shots&per_page=100&page=1`]: {
              artifacts: [],
            },
          }),
        ),
      ).toEqual([]);
      // The matrix goes to step outputs, and the job's own repo and default branch are used, not
      // main's or none.
      const outputs = path.join(root, 'outputs');
      process.env.GITHUB_OUTPUT = outputs;
      writeFileSync(file, JSON.stringify(wr({ event: 'workflow_dispatch', head_branch: 'trunk' })));
      const seen: string[] = [];
      const spy = (routes: Record<string, unknown>) => (method: string, route: string) => {
        seen.push(route);
        return api(routes)(method, route);
      };
      expect(
        main(
          {
            GITHUB_EVENT_PATH: file,
            GITHUB_EVENT_NAME: 'workflow_run',
            GITHUB_REPOSITORY: REPO,
            DEFAULT_BRANCH: 'trunk',
          },
          spy({
            [`GET repos/${REPO}/actions/runs/11/artifacts?name=visual-shots&per_page=100&page=1`]: {
              artifacts: [],
            },
          }),
        ),
      ).toEqual([]);
      expect(seen).toEqual([`repos/${REPO}/actions/runs/11/artifacts?name=visual-shots&per_page=100&page=1`]);
      writeFileSync(file, JSON.stringify(wr({})));
      const found = main(
        { GITHUB_EVENT_PATH: file, GITHUB_EVENT_NAME: 'workflow_run', GITHUB_REPOSITORY: REPO },
        api({
          [pulls]: [{ number: 5, state: 'open', head: { sha: HEAD, repo: own }, base: { ref: 'main' } }],
        }),
      );
      expect(found).toEqual([{ kind: 'pr', number: 5, run: 11 }]);
      // A failed run of main's looks at whether its tip counted on it (retake.ts).
      writeFileSync(file, JSON.stringify(wr({ event: 'push', head_branch: 'trunk', conclusion: 'failure' })));
      seen.length = 0;
      const failed = { GITHUB_EVENT_PATH: file, GITHUB_REPOSITORY: REPO, DEFAULT_BRANCH: 'trunk' };
      const quiet = spy({ [`GET repos/${REPO}/pulls?state=open&base=trunk&per_page=100&page=1`]: [], [WAITING]: {} });
      main({ ...failed, GITHUB_EVENT_NAME: 'workflow_run' }, quiet);
      expect(seen[0]).toBe(`repos/${REPO}/actions/runs/11/artifacts?name=visual-shots`);
      const written = readFileSync(outputs, 'utf8');
      expect(written).toMatch(/targets<<(\S+)\n\[\]\n\1\nany<<(\S+)\nfalse\n\2\n/);
      expect(written).toMatch(/targets<<(\S+)\n\[\{"kind":"pr","number":5,"run":11\}\]\n\1\nany<<(\S+)\ntrue\n\2\n/);
      delete process.env.GITHUB_OUTPUT;
      process.env.APP_ROOT = tmpdir();
      expect(() => main({}, api({}))).toThrow(/no visual-review key/);
    } finally {
      delete process.env.APP_ROOT;
    }
  });
});

describe('isDescriptionRun', () => {
  it('is the description tool by its file, under either name, and nothing else', () => {
    expect(isDescriptionRun({ path: '.github/workflows/pr-description.yml' })).toBe(true);
    expect(isDescriptionRun({ path: '.github/workflows/pr-changes.yml' })).toBe(true);
    expect(isDescriptionRun({ path: '.github/workflows/pr-changes.yml.orig' })).toBe(false);
    expect(isDescriptionRun({})).toBe(false);
  });
});

describe('tickEdit', () => {
  const body = (mark: string, goal = 'Goal.', gif = ' ') =>
    `${goal}\n\n- [${mark}] **You:** Screens approved\n- [${gif}] **You:** No GIF needed: still`;
  const edit = (from: unknown, to: unknown, changes: Record<string, unknown> = {}) => ({
    action: 'edited',
    changes: { body: { from }, ...changes },
    pull_request: { body: to },
  });

  it('is a tick or an untick of Screens approved, whatever the line endings', () => {
    expect(tickEdit(edit(body(' '), body('x')))).toBe(true);
    expect(tickEdit(edit(body('x'), body(' ')))).toBe(true);
    expect(tickEdit(edit(body(' ').replaceAll('\n', '\r\n'), body('x')))).toBe(true);
  });

  it('is no other edit', () => {
    expect(tickEdit(edit(body(' '), body('x', 'Goal, edited.')))).toBe(false);
    expect(tickEdit(edit(body(' '), body(' ', 'Goal.', 'x')))).toBe(false);
    expect(tickEdit(edit(body(' '), body('x', 'Goal.', 'x')))).toBe(false);
    expect(tickEdit(edit(body(' '), body(' ')))).toBe(false);
    expect(tickEdit(edit(body(' '), body('x'), { base: {} }))).toBe(false);
    expect(tickEdit(edit(null, body('x')))).toBe(false);
    expect(tickEdit({ action: 'synchronize', pull_request: { body: body('x') } })).toBe(false);
    expect(tickEdit({ ...edit(body(' '), body('x')), action: 'opened' })).toBe(false);
    expect(tickEdit({ action: 'edited', pull_request: { body: body('x') } })).toBe(false);
    expect(tickEdit(edit(body(' '), null))).toBe(false);
  });
});
