// Where review finds main's shots, and what it says while it has none.
import { describe, expect, it } from 'vitest';
import { enable } from '../dependabot-merge/enable.ts';
import { testPng } from '../lib/test-pixels.ts';
import { blocks } from '../describe/describe.ts';
import { recordLine } from './record.ts';
import { BOT, review } from './review.ts';
import { settings } from './settings.ts';
import type { Settings } from './settings.ts';
import { REPO, HEAD, BASE, MB, OPEN, s, pushed, byHand, fake, PR, actions, recorded } from './test-review.ts';

/** A run by hand's manifest: main's when it names no issue. */
const dispatched = (mockupIssue: number | null, sha = BASE) => ({
  version: 1,
  sha,
  base: sha,
  event: 'workflow_dispatch',
  mockupIssue,
});

describe('review, main’s shots and what it waits for', () => {
  it("waits for main's shots", () => {
    const f = fake({
      routes: {
        [`GET repos/${REPO}/actions/workflows/visual.yml/runs?event=push&branch=main&head_sha=${BASE}&per_page=10`]: {
          workflow_runs: [{ id: 2, event: 'pull_request', status: 'in_progress' }],
        },
      },
    });
    review(PR, { s, io: f.io });
    expect(f.posted()).toMatchObject({ state: 'pending' });
    expect(f.handoffs).toEqual([]);
  });

  it("fails when main's run has no shots", () => {
    const f = fake({ shots: { 1: { 'shots/a.png': testPng() }, 2: null } });
    review(PR, { s, io: f.io });
    expect(f.posted()?.description).toMatch(/^Main has no screenshots/);
  });

  it.each([
    ['its own run failed', 'failure', `https://github.com/${REPO}/actions/runs/1`],
    ['another run is taking screenshots', 'pending', `https://github.com/${REPO}/actions/workflows/visual.yml`],
    ['another run failed', 'failure', `https://github.com/${REPO}/actions/runs/9`],
  ])('posts nothing over a row that says %s', (_why, state, url) => {
    const f = fake({
      statuses: [{ ...actions(state, 'Screenshots: the run'), context: 'PR / Visual changes', target_url: url }],
    });
    review(PR, { s, io: f.io });
    expect(f.posted()).toBeUndefined();
  });

  it('passes once its own run’s state says the screenshots are taken', () => {
    const url = `https://github.com/${REPO}/actions/runs/1`;
    const f = fake({
      statuses: [
        {
          ...actions('pending', 'Screenshots: taken, comparing them'),
          context: 'PR / Visual changes',
          target_url: url,
        },
      ],
    });
    review(PR, { s, io: f.io });
    expect(f.posted()).toBeDefined();
  });

  it('posts nothing while its run is being re-run, which says how it stands itself', () => {
    const f = fake({
      routes: { [`GET repos/${REPO}/actions/runs/1`]: { id: 1, head_sha: HEAD, status: 'in_progress' } },
    });
    review(PR, { s, io: f.io });
    expect(f.posted()).toBeUndefined();
  });

  it('posts from a run GitHub says is completed, and says why when the row holds it back', () => {
    const done = {
      [`GET repos/${REPO}/actions/runs/1`]: { id: 1, head_sha: HEAD, conclusion: 'success', status: 'completed' },
    };
    const f = fake({ routes: done });
    review(PR, { s, io: f.io });
    expect(f.posted()).toBeDefined();

    const url = `https://github.com/${REPO}/actions/runs/9`;
    const held = fake({
      statuses: [
        { ...actions('pending', 'Screenshots: taking them'), context: 'PR / Visual changes', target_url: url },
      ],
    });
    const lines: string[] = [];
    review(PR, { s, io: { ...held.io, log: (line) => lines.push(line) } });
    expect(lines).toContain('visual-review: #5: the row says how a screenshot run stands, so no verdict yet');
  });

  it('keeps its mark on the link to its run, out of the row’s text', () => {
    const f = fake();
    review(PR, { s, io: f.io });
    const body = f.calls.find((c) => c.method === 'POST')?.body as { description: string; target_url: string };
    expect(body.description).not.toContain('[vr:');
    expect(body.target_url).toMatch(
      new RegExp(`^https://github.com/${REPO}/actions/runs/1#vr:[0-9a-f]{8}@1000\\+t~[0-9a-f]{8}$`),
    );
  });

  it('passes "no screens taken" only from a run that succeeded with no artifact', () => {
    const none = fake({ shots: { 1: null } });
    review(PR, { s, io: none.io });
    expect(none.posted()?.description).toBe('No screens taken');
    const failed = fake({ shots: { 1: null }, conclusion: 'failure' });
    review(PR, { s, io: failed.io });
    expect(failed.posted()?.description).toBe('No screenshots: visual failed');
    const expired = fake({ shots: { 1: null }, expired: true });
    review(PR, { s, io: expired.io });
    expect(expired.posted()?.state).toBe('failure');
  });

  it('fails when main has no push run for the base at all', () => {
    const f = fake({
      routes: {
        [`GET repos/${REPO}/actions/workflows/visual.yml/runs?event=push&branch=main&head_sha=${BASE}&per_page=10`]: {
          workflow_runs: [],
        },
      },
    });
    review(PR, { s, io: f.io });
    expect(f.posted()?.description).toMatch(/^Main has no screenshots/);
  });

  it("replaces the 'waiting' note with why there is no table when main has no shots", () => {
    const f = fake({
      body: recorded({ sha: MB, assets: ['0001aaaa-1111'] }),
      shots: { 1: { 'shots/a.png': testPng() }, 2: null },
    });
    review(PR, { s, io: f.io });
    expect(f.handoffs).toHaveLength(1);
    const { handoff } = f.handoffs[0];
    expect(handoff.section).toMatch(/^⚠️ \*\*No table for `aaaaaaa`:\*\* main has no screenshots of `bbbbbbb`/);
    expect(handoff.record).toMatchObject({ sha: HEAD });
    expect(handoff.assets).toEqual(['0001aaaa-1111']);
    expect(handoff.pictures).toEqual([]);
    expect(handoff.legacy).toEqual([]);
    expect(f.handoffs[0].files).toEqual([]);
  });

  it('says so when the screenshot run failed, and writes nothing where no table was ever there', () => {
    const failed = fake({
      body: recorded({ sha: MB }),
      shots: { 1: null },
      conclusion: 'failure',
    });
    review(PR, { s, io: failed.io });
    expect(failed.handoffs[0].handoff.section).toContain('the screenshot run `visual` failed');
    const fresh = fake({ shots: { 1: null }, conclusion: 'failure' });
    review(PR, { s, io: fresh.io });
    expect(fresh.handoffs).toEqual([]);
  });

  it("takes main's shots from a run by hand on main that is no mockup when the base has no push run", () => {
    const f = fake({
      shots: {
        1: { 'shots/a.png': testPng(10, 10, 5), 'shots/b.png': testPng() },
        3: { 'shots/a.png': testPng(), 'shots/b.png': testPng() },
      },
      manifests: { 3: dispatched(null) },
      routes: {
        [pushed(BASE)]: { workflow_runs: [] },
        [byHand(BASE)]: { workflow_runs: [{ id: 3, event: 'pull_request', status: 'completed' }] },
      },
    });
    review(PR, { s, io: f.io });
    expect(f.posted()).toMatchObject({
      state: 'success',
      description: expect.stringMatching(/1 screen/) as unknown,
    });
    expect(f.handoffs).toHaveLength(1);
  });

  it("takes main's shots from a run by hand when main's push run has none", () => {
    const f = fake({
      shots: {
        1: { 'shots/a.png': testPng(10, 10, 5), 'shots/b.png': testPng() },
        2: null,
        3: { 'shots/a.png': testPng(), 'shots/b.png': testPng() },
      },
      manifests: { 3: dispatched(null) },
      routes: { [byHand(BASE)]: { workflow_runs: [{ id: 3, event: 'pull_request', status: 'completed' }] } },
    });
    review(PR, { s, io: f.io });
    expect(f.posted()?.description).toMatch(/1 screen/);
  });

  it("never takes a mockup's shots, or another commit's, for main's", () => {
    // Run 4, the newest, is a mockup whose shots match the PR's: taken for
    // main's, they'd show no change. Run 5 says it's of another commit.
    const routes = {
      [pushed(BASE)]: { workflow_runs: [] },
      [byHand(BASE)]: {
        workflow_runs: [
          { id: 3, event: 'pull_request', status: 'completed' },
          { id: 5, event: 'pull_request', status: 'completed' },
          { id: 4, event: 'pull_request', status: 'completed' },
        ],
      },
    };
    const shots = {
      1: { 'shots/a.png': testPng(10, 10, 5), 'shots/b.png': testPng() },
      3: { 'shots/a.png': testPng(), 'shots/b.png': testPng() },
      4: { 'shots/a.png': testPng(10, 10, 5), 'shots/b.png': testPng() },
      5: { 'shots/a.png': testPng(10, 10, 5), 'shots/b.png': testPng() },
    };
    const f = fake({
      shots,
      manifests: { 3: dispatched(null), 4: dispatched(9), 5: dispatched(null, MB) },
      routes,
    });
    review(PR, { s, io: f.io });
    expect(f.posted()?.description).toMatch(/1 screen/);

    const only = fake({
      shots,
      manifests: { 4: dispatched(9) },
      routes: { ...routes, [byHand(BASE)]: { workflow_runs: [{ id: 4, event: 'pull_request', status: 'completed' }] } },
    });
    review(PR, { s, io: only.io });
    expect(only.posted()).toEqual({
      state: 'failure',
      context: 'PR / Visual changes',
      description: `Main has no screenshots of bbbbbbb: run visual.yml by hand (Actions → Run workflow) while main is at bbbbbbb, or update this PR's branch`,
    });
  });

  it("passes over a run by hand whose manifest can't be read, or doesn't say it's main's", () => {
    const shots = {
      1: { 'shots/a.png': testPng(10, 10, 5), 'shots/b.png': testPng() },
      3: { 'shots/a.png': testPng(), 'shots/b.png': testPng() },
      4: { 'shots/a.png': testPng(10, 10, 5), 'shots/b.png': testPng() },
      5: { 'shots/a.png': testPng(10, 10, 5), 'shots/b.png': testPng() },
      6: { 'shots/a.png': testPng(10, 10, 5), 'shots/b.png': testPng() },
    };
    const unsaid: Record<string, unknown> = dispatched(null);
    delete unsaid.mockupIssue;
    const logs: string[] = [];
    const f = fake({
      shots,
      manifests: {
        3: dispatched(null),
        4: { ...dispatched(null), version: 2 },
        5: unsaid,
        6: { ...dispatched(null), event: 'push' },
      },
      routes: {
        [pushed(BASE)]: { workflow_runs: [] },
        [byHand(BASE)]: {
          workflow_runs: [3, 4, 5, 6].map((id) => ({ id, status: 'completed' })),
        },
      },
    });
    f.io.log = (l) => logs.push(l);
    review(PR, { s, io: f.io });
    // Runs 4 to 6 would show no change: run 3, the oldest, is main's.
    expect(f.posted()?.description).toMatch(/1 screen/);
    expect(logs.filter((l) => l.startsWith('::warning::'))).toEqual([
      expect.stringMatching(/^::warning::run 5: .*doesn't say whether it's a mockup's/),
      expect.stringMatching(/^::warning::run 4: .*isn't one visual-shots wrote/),
    ]);
  });

  it("waits for main's push run even with a run by hand that took no shots", () => {
    const f = fake({
      shots: { 1: { 'shots/a.png': testPng() } },
      routes: {
        [pushed(BASE)]: { workflow_runs: [{ id: 2, event: 'pull_request', status: 'in_progress' }] },
        [byHand(BASE)]: { workflow_runs: [{ id: 3, event: 'pull_request', status: 'completed' }] },
      },
    });
    review(PR, { s, io: f.io });
    expect(f.posted()).toMatchObject({ state: 'pending' });
  });

  it('looks again once after posting "waiting", in case main\'s run just finished', () => {
    let reads = 0;
    const route = `GET repos/${REPO}/actions/workflows/visual.yml/runs?event=push&branch=main&head_sha=${BASE}&per_page=10`;
    const f = fake();
    const api = f.io.api;
    f.io.api = (method, r, body) => {
      if (`${method} ${r}` === route) {
        reads++;
        return { workflow_runs: [{ id: 2, event: 'pull_request', status: reads === 1 ? 'in_progress' : 'completed' }] };
      }
      return api(method, r, body);
    };
    review(PR, { s, io: f.io });
    const posts = f.calls.filter((c) => c.method === 'POST').map((c) => (c.body as { state: string }).state);
    expect(posts).toEqual(['pending', 'success']);
    expect(f.handoffs).toHaveLength(1);
  });

  it('posts "waiting" once when main\'s run is still going on the second look', () => {
    const route = `GET repos/${REPO}/actions/workflows/visual.yml/runs?event=push&branch=main&head_sha=${BASE}&per_page=10`;
    const f = fake({
      routes: { [route]: { workflow_runs: [{ id: 2, event: 'pull_request', status: 'in_progress' }] } },
    });
    review(PR, { s, io: f.io });
    const posts = f.calls.filter((c) => c.method === 'POST');
    expect(posts.map((c) => (c.body as { state: string }).state)).toEqual(['pending']);
    expect(f.handoffs).toHaveLength(0);
  });

  describe("when the base's merge took no pictures of its own", () => {
    const EARLIER = 'e'.repeat(40);
    const named = (sha?: string) => ({
      [`GET repos/${REPO}/actions/runs/7/artifacts?per_page=100&page=1`]: {
        artifacts: sha ? [{ name: `visual-shots-same-as-${sha}` }] : [],
      },
    });
    const earlier = (status: string) => ({
      [pushed(BASE)]: { workflow_runs: [{ id: 7, status: 'completed' }] },
      [pushed(EARLIER)]: { workflow_runs: [{ id: 2, status }] },
      [byHand(EARLIER)]: { workflow_runs: [] },
      ...named(EARLIER),
    });

    it('compares with the commit its run named', () => {
      const f = fake({ routes: earlier('completed') });
      review(PR, { s, io: f.io });
      expect(f.posted()?.description).toMatch(/^1 screen changed, approved/);
    });

    it('waits for that commit, so the end of its run settles the PR', () => {
      const f = fake({ body: recorded({ sha: MB }), routes: earlier('in_progress') });
      review(PR, { s, io: f.io });
      expect(f.posted()).toMatchObject({ state: 'pending', description: "Waiting for main's screenshots of eeeeeee" });
      expect(f.handoffs[0].handoff.section).toContain("waiting for main's screenshots of `eeeeeee`");
    });

    it('has nothing to compare with when its run named none', () => {
      const f = fake({ routes: { ...earlier('completed'), ...named() } });
      review(PR, { s, io: f.io });
      expect(f.posted()?.state).toBe('failure');
    });
  });

  it('says why there is no table when main has no runs of the base at all', () => {
    const f = fake({
      body: recorded({ sha: MB, assets: ['0001aaaa-1111'] }),
      routes: { [pushed(BASE)]: {}, [byHand(BASE)]: {} },
    });
    review(PR, { s, io: f.io });
    expect(f.handoffs[0].handoff.section).toContain('main has no screenshots of `bbbbbbb`');
  });

  it("passes over a run by hand whose manifest doesn't say whether it is a mockup's", () => {
    const f = fake({
      body: recorded({ sha: MB, assets: ['0001aaaa-1111'] }),
      shots: {
        1: { 'shots/a.png': testPng(10, 10, 5) },
        3: { 'shots/a.png': testPng() },
      },
      manifests: { 3: { version: 1, sha: BASE, base: BASE, event: 'workflow_dispatch' } },
      routes: {
        [pushed(BASE)]: { workflow_runs: [] },
        [byHand(BASE)]: { workflow_runs: [{ id: 3, event: 'pull_request' }] },
      },
    });
    review(PR, { s, io: f.io });
    expect(f.handoffs[0].handoff.section).toContain('main has no screenshots of `bbbbbbb`');
  });

  it('fails a shot taller than one screen, naming it', () => {
    const f = fake({
      shots: {
        1: { 'shots/a.png': testPng(10, 30, 5) },
        2: { 'shots/a.png': testPng(10, 30) },
      },
    });
    review(PR, { s, io: f.io });
    expect(f.posted()).toMatchObject({
      state: 'failure',
      description: 'a.png is taller than one screen: capture one screen, not the whole page',
    });
  });

  it('fails a new screen shot on a desktop only', () => {
    const wide = settings({
      workflow: 'visual.yml',
      job: 'visual',
      folders: ['shots'],
      columns: [
        { label: 'Phone', file: '{state}-phone.png' },
        { label: 'Desktop', file: '{state}-desktop.png' },
      ],
    }) as Settings;
    const f = fake({
      shots: { 1: { 'shots/home-desktop.png': testPng(10, 10, 5) }, 2: {} },
    });
    review(PR, { s: wide, io: f.io });
    expect(f.posted()).toMatchObject({
      state: 'failure',
      description: expect.stringContaining('No phone shot of home') as unknown,
    });
  });

  it('fingerprints what the shots hold, so another picture is another result', () => {
    const fingerprintOf = (seed: number) => {
      const f = fake({
        shots: { 1: { 'shots/a.png': testPng(10, 10, seed) }, 2: { 'shots/a.png': testPng() } },
      });
      review(PR, { s, io: f.io });
      return f.handoffs[0].handoff.record.fingerprint;
    };
    expect(fingerprintOf(5)).toBe(fingerprintOf(5));
    expect(fingerprintOf(5)).not.toBe(fingerprintOf(9));
  });

  it("doesn't open the Screens approved box for a new head whose box is already open", () => {
    const f = fake({ prBody: OPEN, statuses: [] });
    review(PR, { s, io: f.io });
    expect(f.calls.some((c) => c.method === 'PATCH')).toBe(false);
  });

  it('drops the last screens until the table fits a description, keeping the first', () => {
    const deep = 'abcdef'
      .split('')
      .map((c) => c.repeat(250))
      .join('/');
    const names = Array.from({ length: 40 }, (_, i) => `shots/${deep}/screen-${String(i).padStart(3, '0')}.png`);
    const [after, before] = [testPng(10, 10, 5), testPng()];
    const f = fake({
      shots: {
        1: Object.fromEntries(names.map((n) => [n, after])),
        2: Object.fromEntries(names.map((n) => [n, before])),
      },
    });
    review(PR, { s, io: f.io });
    const { section } = f.handoffs[0].handoff;
    expect(section.length).toBeLessThanOrEqual(45_000);
    expect(section.length).toBeGreaterThan(30_000);
    expect(section).toContain('screen-000');
    expect(section).not.toContain('screen-039');
  });

  it("logs, and doesn't fail, when auto-merge can't be turned on: an error only when BOT_PR_TOKEN was refused", () => {
    const f = fake({ headRef: 'dependabot/npm_and_yarn/x' });
    const logged: string[] = [];
    f.io.log = (line) => logged.push(line);
    // enable.ts itself, reading a qualifying PR, its merge call failing as gh does.
    const failing = (stderr: string) => () =>
      enable(
        { GITHUB_REPOSITORY: REPO, PR_NUMBER: '5' },
        (args) =>
          args[1] === 'view'
            ? JSON.stringify({
                state: 'OPEN',
                author: { login: 'app/dependabot' },
                headRefName: 'dependabot/npm_and_yarn/x',
                autoMergeRequest: null,
              })
            : '',
        {
          merge: () => {
            throw Object.assign(new Error('Command failed: gh pr merge'), { stderr });
          },
        },
      );
    f.io.enable = failing('HTTP 502: Bad Gateway (https://api.github.com/graphql)');
    expect(review(PR, { s, io: f.io })).toBe(5);
    f.io.enable = failing('GraphQL: Resource not accessible by personal access token');
    expect(review(PR, { s, io: f.io })).toBe(5);
    expect(logged.filter((l) => l.includes('auto-merge'))).toEqual([
      "::warning::couldn't turn auto-merge on: Command failed: gh pr merge",
      expect.stringMatching(
        /^::error::couldn't turn auto-merge on: BOT_PR_TOKEN couldn't turn auto-merge on for .*#5 \(GraphQL: Resource not accessible by personal access token\): it needs Contents and Pull requests read and write/,
      ),
    ]);
  });

  it('refuses shots of another commit, and a base that is too old', () => {
    expect(() =>
      review(PR, {
        s,
        io: fake({
          manifest: { version: 1, sha: MB, base: BASE, event: 'pull_request', mockupIssue: null },
        }).io,
      }),
    ).toThrow(/not the run's commit/);
    expect(() =>
      review(PR, {
        s,
        io: fake({
          routes: { [`GET repos/${REPO}/compare/${MB}...${BASE}`]: { status: 'behind' } },
        }).io,
      }),
    ).toThrow(/older than the PR's merge base/);
  });

  describe("a PR stacked on another PR's branch", () => {
    const STACK = 'c'.repeat(40);
    const stacked = (
      o: Parameters<typeof fake>[0] = {},
      below: unknown = { workflow_runs: [{ id: 2, event: 'pull_request', status: 'completed' }] },
    ) =>
      fake({
        manifest: { version: 1, sha: HEAD, base: STACK, event: 'pull_request', mockupIssue: null },
        ...o,
        routes: {
          [`GET repos/${REPO}/compare/${STACK}...main`]: { status: 'diverged' },
          [`GET repos/${REPO}/git/commits/${STACK}`]: { message: 'Add a page', parents: [{ sha: BASE }] },
          [`GET repos/${REPO}/actions/workflows/visual.yml/runs?head_sha=${STACK}&per_page=20`]: below,
          ...o.routes,
        },
      });

    it("compares with the branch below's own finished shots, and says so", () => {
      const f = stacked();
      expect(review(PR, { s, io: f.io })).toBe(5);
      const { section } = f.handoffs[0].handoff;
      expect(section).toContain('compared with the branch below it at [`ccccccc`]');
      expect(section).not.toContain('compared with main');
      expect(f.calls.map((c) => c.route)).not.toContain(`repos/${REPO}/compare/main...${HEAD}`);
    });

    describe('in a GitHub stack, on the test merge of the PR below', () => {
      const MERGE = 'd'.repeat(40);
      const merged = (message: string, runsOf: string) =>
        stacked({
          manifest: { version: 1, sha: HEAD, base: MERGE, event: 'pull_request', mockupIssue: null },
          routes: {
            [`GET repos/${REPO}/compare/${MERGE}...main`]: { status: 'diverged' },
            [`GET repos/${REPO}/git/commits/${MERGE}`]: { message, parents: [{ sha: BASE }, { sha: STACK }] },
            [`GET repos/${REPO}/actions/workflows/visual.yml/runs?head_sha=${runsOf}&per_page=20`]: {
              workflow_runs: [{ id: 2, event: 'pull_request', status: 'completed' }],
            },
          },
        });

      it("compares with that PR's head, which has the shots", () => {
        const f = merged(`Merge ${STACK} into ${BASE}`, STACK);
        review(PR, { s, io: f.io });
        expect(f.handoffs[0].handoff.section).toContain('compared with the branch below it at [`ccccccc`]');
      });

      it('compares with a merge made in the branch below as its own tip', () => {
        const f = merged("Merge branch 'main' into below", MERGE);
        review(PR, { s, io: f.io });
        expect(f.handoffs[0].handoff.section).toContain('compared with the branch below it at [`ddddddd`]');
      });
    });

    it("reads no push run on the branch below's tip, however new", () => {
      const f = stacked(
        {},
        {
          workflow_runs: [
            { id: 2, event: 'pull_request', status: 'completed' },
            { id: 3, event: 'push', status: 'in_progress' },
          ],
        },
      );
      review(PR, { s, io: f.io });
      expect(f.handoffs[0].handoff.section).toContain('compared with the branch below it');
    });

    it("waits while the branch below's shots are still being taken", () => {
      const f = stacked(
        { body: recorded({ sha: MB, assets: ['0001aaaa-1111'] }) },
        {
          workflow_runs: [{ id: 2, event: 'pull_request', status: 'in_progress' }],
        },
      );
      review(PR, { s, io: f.io });
      expect(f.handoffs[0].handoff.section).toContain("waiting for the branch below's screenshots of `ccccccc`");
    });

    it('has no table when the branch below has no run or its shots are gone', () => {
      const none = stacked({ body: recorded({ sha: MB, assets: ['0001aaaa-1111'] }) }, {});
      review(PR, { s, io: none.io });
      expect(none.handoffs[0].handoff.section).toContain('the branch below it has no screenshots of `ccccccc`');
      const gone = stacked({
        body: recorded({ sha: MB, assets: ['0001aaaa-1111'] }),
        shots: { 1: { 'shots/a.png': testPng() }, 2: null },
      });
      review(PR, { s, io: gone.io });
      expect(gone.handoffs[0].handoff.section).toContain('No table for `aaaaaaa`');
    });
  });

  it("refuses a mockup whose shots' base isn't on main, as a PR's stacked one may be", () => {
    expect(() =>
      review(
        { kind: 'issue', number: 9, run: 1 },
        {
          s,
          io: fake({
            manifest: {
              version: 1,
              sha: HEAD,
              base: BASE,
              event: 'workflow_dispatch',
              mockupIssue: 9,
            },
            routes: {
              [`GET repos/${REPO}/issues/9`]: { state: 'open', body: 'Plan.' },
              [`GET repos/${REPO}/compare/${BASE}...main`]: { status: 'diverged' },
            },
          }).io,
        },
      ),
    ).toThrow("the shots' base bbbbbbb isn't on main");
  });

  /** A mockup's fake GitHub, for issue 9. */
  const mockup = (routes: Record<string, unknown> = {}) =>
    fake({
      manifest: { version: 1, sha: HEAD, base: HEAD, event: 'workflow_dispatch', mockupIssue: 9 },
      routes: {
        [`GET repos/${REPO}/issues/9`]: { state: 'open', body: 'Plan.' },
        [`GET repos/${REPO}/compare/${HEAD}...main`]: { status: 'identical' },
        [`GET repos/${REPO}/actions/workflows/visual.yml/runs?event=push&branch=main&head_sha=${HEAD}&per_page=10`]: {
          workflow_runs: [{ id: 2, event: 'pull_request', status: 'completed' }],
        },
        [`GET repos/${REPO}/issues/9/comments?per_page=100&page=1`]: [],
        ...routes,
      },
    });

  it('hands off nothing for a mockup main has no shots to compare with', () => {
    const f = mockup({ [pushed(HEAD)]: {}, [byHand(HEAD)]: {} });
    expect(review({ kind: 'issue', number: 9, run: 1 }, { s, io: f.io })).toBe(9);
    expect(f.handoffs).toEqual([]);
  });

  it("hands off a mockup's table for its issue, with no status", () => {
    const f = mockup();
    expect(review({ kind: 'issue', number: 9, run: 1 }, { s, io: f.io })).toBe(9);
    expect(f.handoffs[0].handoff).toMatchObject({ kind: 'issue', number: 9, run: 1 });
    expect(f.posted()).toBeUndefined();
  });

  it("keeps the newer run in a mockup's record when it renders the same result again", () => {
    const first = mockup();
    review({ kind: 'issue', number: 9, run: 1 }, { s, io: first.io });
    const { record, pictures } = first.handoffs[0].handoff;
    const assets = pictures.map((_, i) => `000${i}aaaa-1111`);
    const body = blocks.write('Plan.', BOT, recordLine({ ...record, run: 1, assets }));
    const f = mockup({ [`GET repos/${REPO}/issues/9`]: { state: 'open', body } });
    review({ kind: 'issue', number: 9, run: 1 }, { s, io: f.io });
    expect(f.handoffs[0].handoff.pictures).toEqual([]);
    // A later mockup run (4) whose shots are the same.
    const later = mockup({
      [`GET repos/${REPO}/issues/9`]: { state: 'open', body },
      [`GET repos/${REPO}/actions/runs/4`]: { id: 1, head_sha: HEAD, conclusion: 'success' },
    });
    review({ kind: 'issue', number: 9, run: 4 }, { s, io: later.io });
    expect(later.handoffs[0].handoff.record.run).toBe(4);
  });

  it('refuses a mockup for a closed issue, a PR or another issue, and skips a run by hand that is no mockup', () => {
    const m = { version: 1, sha: HEAD, base: HEAD, event: 'workflow_dispatch', mockupIssue: 9 };
    const issue = { kind: 'issue', number: 9, run: 1 } as const;
    expect(() =>
      review(issue, {
        s,
        io: fake({
          manifest: m,
          routes: { [`GET repos/${REPO}/issues/9`]: { state: 'open', pull_request: {} } },
        }).io,
      }),
    ).toThrow(/isn't an open issue/);
    expect(() => review({ ...issue, number: 8 }, { s, io: fake({ manifest: m }).io })).toThrow(/are for #9, not #8/);
    const none = fake({ manifest: { ...m, mockupIssue: null } });
    expect(review(issue, { s, io: none.io })).toBeNull();
  });
});
