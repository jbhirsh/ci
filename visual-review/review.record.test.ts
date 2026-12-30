// The record a review leaves, what it leaves alone, and a tick.
import { describe, expect, it, vi } from 'vitest';
import { testPng } from '../lib/test-pixels.ts';
import { blocks, SECTION, uploadMarker } from '../describe/describe.ts';
import { recordLine, slotKey } from './record.ts';
import type { Record as RecordLine } from './record.ts';
import { BOT, earlierResult, HEADS_LOOKED_AT, review } from './review.ts';
import { UPLOAD_FORMAT } from './review-types.ts';
import { growth, pictureFile } from './review-publish.ts';
import { checkBase } from './review-reference.ts';
import {
  REPO,
  HEAD,
  BASE,
  MB,
  TICKED,
  OPEN,
  LOOKED,
  s,
  pushed,
  byHand,
  fake,
  PR,
  actions,
  recorded,
  firstResult,
} from './test-review.ts';

describe('earlierResult', () => {
  const sha = (n: number) => String(n).padStart(40, '0');
  /**
   * The io for a PR with these commits (oldest first), force-pushed heads and statuses.
   */
  const io = ({
    commits,
    pushed = [],
    statuses,
  }: {
    commits: string[];
    pushed?: [string, string][];
    statuses: Record<string, unknown[]>;
  }) => {
    const asked: string[] = [];
    const f = fake({
      // Each force-push oldest first, as GraphQL lists them: it replaced `before`, made `after`.
      pushed: pushed.map(([before, after]) => ({
        beforeCommit: { oid: before },
        afterCommit: { oid: after },
      })),
      routes: {
        [`GET repos/${REPO}/pulls/5/commits?per_page=100&page=1`]: commits.map((c) => ({ sha: c })),
      },
    });
    const api = f.io.api;
    f.io.api = (method, route, body) => {
      const m = /commits\/([0-9a-f]{40})\/statuses/.exec(route);
      if (m) {
        asked.push(m[1]);
        return statuses[m[1]] ?? [];
      }
      return api(method, route, body);
    };
    return { io: f.io, asked };
  };

  it("walks the PR's heads newest first, past a pending or failed status, to the first result", () => {
    const f = io({
      commits: [sha(1), sha(2), sha(3), HEAD],
      statuses: {
        [sha(3)]: [actions('pending', "Waiting for main's screenshots of abc1234")],
        [sha(2)]: [actions('failure', 'Visual review failed: HTTP 502')],
        [sha(1)]: [actions('success', 'x [vr:12345678@5]')],
      },
    });
    expect(earlierResult(f.io, 5, HEAD)?.description).toBe('x [vr:12345678@5]');
    expect(f.asked).toEqual([HEAD, sha(3), sha(2), sha(1)]);
  });

  it('stops at a result with no mark, so one that went away and came back is shown afresh', () => {
    const f = io({
      commits: [sha(1), sha(2), HEAD],
      statuses: {
        [sha(2)]: [actions('success', 'No visual changes')],
        [sha(1)]: [actions('success', 'x [vr:12345678@5]')],
      },
    });
    expect(earlierResult(f.io, 5, HEAD)?.description).toBe('No visual changes');
  });

  it('reads the heads force-pushes made and replaced, newest first, so a rebase keeps a result', () => {
    const f = io({
      commits: [HEAD],
      pushed: [
        [sha(6), sha(7)],
        [sha(7), sha(8)],
      ],
      statuses: { [sha(6)]: [actions('failure', 'merges itself [vr:12345678@5]')] },
    });
    // A failure with a mark is a result too.
    expect(earlierResult(f.io, 5, HEAD)?.description).toBe('merges itself [vr:12345678@5]');
    expect(f.asked).toEqual([HEAD, sha(8), sha(7), sha(6)]);
  });

  it("starts at the head's own status, past one that is pending", () => {
    const f = io({
      commits: [sha(1), HEAD],
      statuses: {
        [HEAD]: [actions('pending', "Waiting for main's screenshots of abc1234")],
        [sha(1)]: [actions('success', 'x [vr:12345678@5]')],
      },
    });
    expect(earlierResult(f.io, 5, HEAD)?.description).toBe('x [vr:12345678@5]');
  });

  it(`looks at no more than ${HEADS_LOOKED_AT} heads, and finds nothing on a new PR`, () => {
    const commits = Array.from({ length: HEADS_LOOKED_AT + 5 }, (_, i) => sha(i + 1));
    const f = io({ commits: [...commits, HEAD], statuses: {} });
    expect(earlierResult(f.io, 5, HEAD)).toBeNull();
    expect(f.asked).toHaveLength(HEADS_LOOKED_AT + 1);
  });
});

describe('checkBase', () => {
  it('needs only main for a mockup', () => {
    const f = fake();
    expect(() => checkBase(f.io, BASE, null)).not.toThrow();
    expect(f.calls).toHaveLength(1);
  });
});

describe('review: what it says and what it leaves alone', () => {
  /** A fake whose log lines are collected. */
  const logging = (o: Parameters<typeof fake>[0] = {}) => {
    const f = fake(o);
    const logged: string[] = [];
    f.io.log = (line) => logged.push(line);
    return { ...f, logged };
  };
  const AGAIN = 'its Screens approved box is open again';

  it('names a base by its short commit, and a missing merge base reads as too old', () => {
    expect(() =>
      checkBase(
        fake({ routes: { [`GET repos/${REPO}/compare/${BASE}...main`]: { status: 'diverged' } } }).io,
        BASE,
        null,
      ),
    ).toThrow("the shots' base bbbbbbb isn't on main");
    expect(() =>
      checkBase(fake({ routes: { [`GET repos/${REPO}/compare/main...${HEAD}`]: {} } }).io, BASE, HEAD),
    ).toThrow("the shots' base bbbbbbb is older than the PR's merge base");
    expect(() =>
      checkBase(
        fake({ routes: { [`GET repos/${REPO}/compare/${MB}...${BASE}`]: { status: 'behind' } } }).io,
        BASE,
        HEAD,
      ),
    ).toThrow("the shots' base bbbbbbb is older than the PR's merge base");
  });

  it('names the commit the shots say they are of by its short form', () => {
    const manifest = { version: 1, sha: 'd'.repeat(40), base: BASE, event: 'pull_request' };
    expect(() => review(PR, { s, io: fake({ manifest }).io })).toThrow(
      "the shots say they're of ddddddd, not the run's commit",
    );
  });

  it('logs a head the PR has moved on from, by its short commit', () => {
    const f = logging({ prHead: MB });
    review(PR, { s, io: f.io });
    expect(f.logged).toEqual(['visual-review: #5 has moved on from aaaaaaa']);
  });

  it('logs the status it posts, and the result of a mockup', () => {
    const f = logging();
    review(PR, { s, io: f.io });
    expect(f.logged).toEqual([`visual-review: #5 success: ${f.posted()?.description}`]);
    const m = logging({
      manifest: { version: 1, sha: HEAD, base: HEAD, event: 'workflow_dispatch', mockupIssue: 9 },
      routes: {
        [`GET repos/${REPO}/issues/9`]: { state: 'open', body: 'Plan.' },
        [`GET repos/${REPO}/compare/${HEAD}...main`]: { status: 'identical' },
        [`GET repos/${REPO}/actions/workflows/visual.yml/runs?event=push&branch=main&head_sha=${HEAD}&per_page=10`]: {
          workflow_runs: [{ id: 2, event: 'pull_request', status: 'completed' }],
        },
        [`GET repos/${REPO}/issues/9/comments?per_page=100&page=1`]: [],
      },
    });
    review({ kind: 'issue', number: 9, run: 1 }, { s, io: m.io });
    expect(m.logged).toEqual(['visual-review: mockup on #9: compared']);
  });

  it('skips a run by hand with no shots or no mockup, saying so, and refuses a closed issue', () => {
    const issue = { kind: 'issue', number: 9, run: 1 } as const;
    const none = logging({ shots: { 1: null } });
    expect(review(issue, { s, io: none.io })).toBeNull();
    expect(none.logged).toEqual(['visual-review: a run by hand that is no mockup: nothing to do']);
    const m = { version: 1, sha: HEAD, base: HEAD, event: 'workflow_dispatch', mockupIssue: 9 };
    const closed = fake({
      manifest: m,
      routes: { [`GET repos/${REPO}/issues/9`]: { state: 'closed' } },
    });
    expect(() => review(issue, { s, io: closed.io })).toThrow(/isn't an open issue/);
  });

  it('opens the box again, saying so, only where the description holds a tick', () => {
    const ticked = logging({ statuses: [], prBody: TICKED, body: TICKED });
    review(PR, { s, io: ticked.io });
    expect(ticked.logged).toContain(`visual-review: #5 has a new head: ${AGAIN}`);
    // The live description is already open: nothing to write, nothing to say.
    const open = logging({ statuses: [], prBody: TICKED, body: OPEN });
    review(PR, { s, io: open.io });
    expect(open.calls.some((c) => c.method === 'PATCH')).toBe(false);
    expect(open.logged.some((l) => l.includes(AGAIN))).toBe(false);
  });

  it("opens the box for a first look at a change a person's PR has, and takes it out where nothing changed", () => {
    const first = { statuses: [], prBody: TICKED, body: TICKED };
    const patched = (f: ReturnType<typeof logging>) => f.calls.some((c) => c.method === 'PATCH');
    const bot = logging({ ...first, typename: 'Bot' });
    review(PR, { s, io: bot.io });
    expect(patched(bot)).toBe(false);
    const same = { 'shots/a.png': testPng() };
    const nothing = logging({ ...first, shots: { 1: same, 2: same } });
    review(PR, { s, io: nothing.io });
    expect(patched(nothing)).toBe(true);
    expect(nothing.logged.some((l) => l.includes(AGAIN))).toBe(false);
    const noShots = logging({ ...first, shots: { 1: null } });
    review(PR, { s, io: noShots.io });
    expect(patched(noShots)).toBe(true);
    const looked = logging({ prBody: TICKED, body: TICKED });
    review(PR, { s, io: looked.io });
    expect(patched(looked)).toBe(false);
    // An open box has nothing to open.
    const open = logging({ statuses: [], prBody: OPEN, body: OPEN });
    review(PR, { s, io: open.io });
    expect(open.logged.some((l) => l.includes(AGAIN))).toBe(false);
  });

  it('reads a PR whose author is gone as no bot, and keeps the result already shown', () => {
    const f = logging({ prBody: TICKED, body: TICKED });
    const graphql = f.io.graphql;
    f.io.graphql = (query, vars) => {
      const data = graphql(query, vars) as {
        repository: { pullRequest: { author: unknown } };
      };
      data.repository.pullRequest.author = null;
      return data;
    };
    review(PR, { s, io: f.io });
    expect(f.posted()?.state).toBe('success');
  });

  it('keeps when a result was first shown while the screens stay the same', () => {
    const fingerprint = firstResult().fingerprint;
    const f = fake({
      statuses: [actions('failure', `1 screen changed: tick "Screens approved" [vr:${fingerprint}@7]`)],
      prBody: OPEN,
      body: OPEN,
    });
    review(PR, { s, io: f.io });
    expect(f.posted()?.description).toMatch(/@7\+t~[0-9a-f]{8}\]$/);
    const other = fake({
      statuses: [actions('failure', 'x [vr:00000000@7]')],
      prBody: OPEN,
      body: OPEN,
    });
    review(PR, { s, io: other.io });
    expect(other.posted()?.description).toMatch(/@1000\+t~[0-9a-f]{8}\]$/);
  });

  it('passes over a force-push with no head on one side', () => {
    const asked: string[] = [];
    const f = fake({
      statuses: [],
      pushed: [{ afterCommit: { oid: 'e'.repeat(40) } }, { beforeCommit: { oid: 'f'.repeat(40) } }],
      routes: {
        [`GET repos/${REPO}/pulls/5/commits?per_page=100&page=1`]: [],
      },
    });
    const api = f.io.api;
    f.io.api = (method, route, body) => {
      const m = /commits\/([0-9a-f]{40})\/statuses/.exec(route);
      if (m) {
        asked.push(m[1]);
        return [];
      }
      return api(method, route, body);
    };
    expect(earlierResult(f.io, 5, HEAD)).toBeNull();
    expect(asked).toEqual([HEAD, 'f'.repeat(40), 'e'.repeat(40)]);
  });

  it("counts a section's growth only for the pictures it has", () => {
    expect(growth('<img src="./03.png">', 2)).toBe(2 * 37);
    expect(growth('<img src="./01.png"><img src="./02.png">', 0)).toBe(0);
  });

  it('says why a table is missing for a run still waiting on main, and only where one was shown', () => {
    const waiting = {
      [pushed(BASE)]: { workflow_runs: [{ id: 2, event: 'pull_request', status: 'in_progress' }] },
    };
    const f = fake({ body: recorded({ sha: MB, assets: ['0001aaaa-1111'] }), routes: waiting });
    review(PR, { s, io: f.io });
    expect(f.handoffs[0].handoff.section).toBe(
      "⚠️ **No table for `aaaaaaa`:** waiting for main's screenshots of `bbbbbbb`. The table appears when they exist.",
    );
    expect(f.handoffs[0].handoff.record.run).toBe(1);
    // Nothing to replace where the description names no earlier table, or this head.
    const fresh = fake({ routes: waiting });
    review(PR, { s, io: fresh.io });
    expect(fresh.handoffs).toEqual([]);
    const same = fake({ body: recorded({ sha: HEAD }), routes: waiting });
    review(PR, { s, io: same.io });
    expect(same.handoffs).toEqual([]);
    // A run with no shots that is no failure has no reason to give.
    const noShots = fake({ body: recorded({ sha: MB }), shots: { 1: null } });
    review(PR, { s, io: noShots.io });
    expect(noShots.handoffs).toEqual([]);
  });

  it("keeps the newer run in the note's record, and gives a mockup no such note", () => {
    const f = fake({
      body: recorded({ sha: MB, run: 9 }),
      shots: { 1: null },
      conclusion: 'failure',
    });
    review(PR, { s, io: f.io });
    expect(f.handoffs[0].handoff.record.run).toBe(9);
    expect(f.handoffs[0].handoff).toMatchObject({ kind: 'pr', legacy: [], pictures: [] });
    const body = blocks.write(
      'Plan.',
      BOT,
      recordLine({
        sha: MB,
        fingerprint: '00000000',
        format: UPLOAD_FORMAT,
        layout: '00000000',
        run: 1,
        assets: [],
      }),
    );
    const mockup = fake({
      manifest: { version: 1, sha: HEAD, base: HEAD, event: 'workflow_dispatch', mockupIssue: 9 },
      shots: { 1: { 'shots/a.png': testPng() }, 2: null },
      routes: {
        [`GET repos/${REPO}/issues/9`]: { state: 'open', body },
        [byHand(HEAD)]: { workflow_runs: [] },
        [`GET repos/${REPO}/compare/${HEAD}...main`]: { status: 'identical' },
        [`GET repos/${REPO}/actions/workflows/visual.yml/runs?event=push&branch=main&head_sha=${HEAD}&per_page=10`]: {
          workflow_runs: [{ id: 2, event: 'pull_request', status: 'completed' }],
        },
      },
    });
    review({ kind: 'issue', number: 9, run: 1 }, { s, io: mockup.io });
    expect(mockup.handoffs).toEqual([]);
  });

  it('uploads again when only the fingerprint differs, and replaces an upload comment for no change', () => {
    const record = firstResult();
    const f = fake({ body: recorded({ ...record, fingerprint: '00000000' }) });
    review(PR, { s, io: f.io });
    expect(f.handoffs[0].files.length).toBeGreaterThan(0);
    // The screens went back to main's, and only an old upload comment shows a table.
    const same = { 'shots/a.png': testPng() };
    const legacy = fake({
      shots: { 1: same, 2: same },
      routes: {
        [`GET repos/${REPO}/issues/5/comments?per_page=100&page=1`]: [
          {
            id: 70,
            node_id: 'N',
            user: { login: 'jbhirsh' },
            body: `${uploadMarker(BOT, MB)}\nfingerprint: 00000000\nformat: 3\nlayout: 00000000\n\n${SECTION}\ntable`,
          },
        ],
      },
    });
    review(PR, { s, io: legacy.io });
    expect(legacy.handoffs[0].handoff.legacy).toEqual(['N']);
  });

  it('ignores an upload comment from another author or another tool', () => {
    const same = { 'shots/a.png': testPng() };
    const body = `${uploadMarker(BOT, MB)}\nfingerprint: 00000000\nformat: 3\nlayout: 00000000\n\n${SECTION}\ntable`;
    const other = (user: string, text: string) =>
      fake({
        shots: { 1: same, 2: same },
        routes: {
          [`GET repos/${REPO}/issues/5/comments?per_page=100&page=1`]: [
            { id: 71, node_id: 'M', user: { login: user }, body: text },
          ],
        },
      });
    const stranger = other('someone-else', body);
    review(PR, { s, io: stranger.io });
    expect(stranger.handoffs).toEqual([]);
    const tool = other('jbhirsh', body.replace(BOT, 'other-bot'));
    review(PR, { s, io: tool.io });
    expect(tool.handoffs).toEqual([]);
  });

  it('sizes a reused table as its upload was, and fits a long one into the description', () => {
    const pr: Record<string, Buffer> = {};
    const deep = ['a', 'b', 'c', 'd'].map((c) => c.repeat(250)).join('/');
    const png = testPng();
    for (let i = 0; i < 51; i++) pr[`shots/${deep}/${String(i).padStart(2, '0')}.png`] = png;
    const first = fake({ shots: { 1: pr, 2: {} } });
    review(PR, { s, io: first.io });
    const { handoff, files } = first.handoffs[0];
    expect(handoff.section.length + growth(handoff.section, files.length)).toBeLessThanOrEqual(45_000);
    const assets = handoff.pictures.map((_, i) => `${String(i).padStart(4, '0')}aaaa-1111`);
    const again = fake({
      shots: { 1: pr, 2: {} },
      body: recorded({ ...handoff.record, assets }),
    });
    review(PR, { s, io: again.io });
    const reused = again.handoffs[0].handoff;
    expect(reused.pictures).toEqual([]);
    expect(reused.section.length + assets.length * 37).toBeLessThanOrEqual(45_000);
  });
});

describe('pictureFile', () => {
  it('numbers the pictures from 01', () => {
    expect([pictureFile(0), pictureFile(11)]).toEqual(['01.png', '12.png']);
  });
});

describe('review of a tick', () => {
  const EVENTS = `GET repos/${REPO}/issues/5/events?per_page=100&page=1`;
  const answerable = (run = 1, sha = HEAD) => ({
    body: blocks.write(
      TICKED,
      BOT,
      `${recordLine({ sha, fingerprint: 'abcdef12', format: UPLOAD_FORMAT, layout: '00000000', run, assets: [] })}\ntable`,
    ),
    statuses: [
      {
        ...actions('failure', '2 screens changed: tick "Screens approved" [vr:abcdef12@7+t]'),
        created_at: '2026-01-02T00:00:00Z',
      },
    ],
    shots: {},
    routes: {
      [`GET repos/${REPO}/actions/runs/1`]: { id: 1, head_sha: HEAD, updated_at: '2026-01-01T00:00:00Z' },
      [EVENTS]: [],
    },
  });
  /** A fake whose event was a tick. */
  const ticked = (o: Parameters<typeof fake>[0]) => {
    const f = fake(o);
    f.io.ticked = true;
    return f;
  };

  it("posts from the head's status, downloading and comparing nothing", () => {
    const f = ticked(answerable());
    f.io.artifact = () => {
      throw new Error('downloaded');
    };
    expect(review(PR, { s, io: f.io })).toBe(5);
    expect(f.posted()).toMatchObject({
      state: 'success',
      description: '2 screens changed, approved [vr:abcdef12@7+t]',
    });
    expect(f.handoffs).toEqual([]);
  });

  it('answers from a status posted the moment the run ended', () => {
    const o = answerable();
    const run = { id: 1, head_sha: HEAD, conclusion: 'success', updated_at: '2026-01-02T00:00:00Z' };
    const routes = { ...o.routes, [`GET repos/${REPO}/actions/runs/1`]: run };
    const f = ticked({ ...o, routes, shots: undefined });
    review(PR, { s, io: f.io });
    expect(f.handoffs).toEqual([]);
  });

  it('reviews in full when the status or the table is not of this head and run', () => {
    for (const o of [
      answerable(9),
      answerable(1, MB),
      { ...answerable(), statuses: LOOKED },
      { ...answerable(), body: TICKED },
      // the box was taken out, so it has to be added back
      {
        ...answerable(),
        prBody: 'Mine.',
        body: `Mine.\n${answerable().body.slice(answerable().body.indexOf('<!-- describe:visual-review -->'))}`.replace(
          /- \[[ x]\].*Screens approved.*/g,
          '',
        ),
      },
      // the base changed since the shots, so the screens are compared again
      ...['base_ref_changed', 'automatic_base_change_succeeded'].map((event) => ({
        ...answerable(),
        routes: { ...answerable().routes, [EVENTS]: [{ event, created_at: '2026-01-01T00:00:00Z' }] },
      })),
      // the run was re-run after the status was posted
      {
        ...answerable(),
        routes: {
          [`GET repos/${REPO}/actions/runs/1`]: {
            id: 1,
            head_sha: HEAD,
            conclusion: 'success',
            updated_at: '2026-01-03T00:00:00Z',
          },
          [EVENTS]: [],
        },
      },
    ]) {
      const f = ticked({ ...o, shots: undefined });
      review(PR, { s, io: f.io });
      expect(f.handoffs).toHaveLength(1);
    }
  });

  it('answers past other events, and a base changed before the shots were taken', () => {
    const o = answerable();
    const events = [
      { event: 'labeled', created_at: '2026-01-02T00:00:00Z' },
      { event: 'base_ref_changed', created_at: '2025-12-31T00:00:00Z' },
    ];
    const f = ticked({ ...o, routes: { ...o.routes, [EVENTS]: events }, shots: undefined });
    review(PR, { s, io: f.io });
    expect(f.handoffs).toEqual([]);
  });

  it('reviews in full when the page lacks a GIF the description now shows', () => {
    const o = answerable();
    const gif = `![GIF: swipe after](https://github.com/user-attachments/assets/${'a'.repeat(32)})`;
    const paged = o.body.replace('assets= -->', 'assets= page=7.8.2027-01-01 -->');
    expect(paged).not.toBe(o.body);
    const stale = ticked({ ...o, body: `${paged}\n${gif}`, shots: undefined });
    review(PR, { s, io: stale.io });
    expect(stale.handoffs).toHaveLength(1);
    const current = ticked({ ...o, body: paged, shots: undefined });
    review(PR, { s, io: current.io });
    expect(current.handoffs).toEqual([]);
  });

  it('reviews in full when a slot was added since the table was placed', () => {
    const o = answerable();
    const slot = '<!-- describe:visual-review:home -->\n<!-- /describe:visual-review:home -->';
    const added = ticked({ ...o, body: `${o.body}\n${slot}`, shots: undefined });
    review(PR, { s, io: added.io });
    expect(added.handoffs).toHaveLength(1);
    // once the record names the slot, a tick is answered from the status again
    const { record } = added.handoffs[0].handoff;
    expect(record.slots).toMatch(/^[0-9a-f]{8}$/);
    const placed = ticked({
      ...o,
      body: o.body.replace('assets= -->', `assets= slots=${record.slots} -->`) + `\n${slot}`,
      shots: undefined,
    });
    review(PR, { s, io: placed.io });
    expect(placed.handoffs).toEqual([]);
  });

  it('does not send the same pictures again while their attach is unfinished', () => {
    const shots = { 1: { 'shots/a.png': testPng() }, 2: {} };
    const first = fake({ shots });
    review(PR, { s, io: first.io });
    const { record } = first.handoffs[0].handoff;
    expect(first.handoffs[0].handoff.pictures).not.toEqual([]);
    const sent = (change: Partial<RecordLine>) => {
      const f = ticked({ shots, body: recorded({ ...record, ...change }) });
      const log = vi.spyOn(f.io, 'log');
      review(PR, { s, io: f.io });
      if (f.handoffs.length === 0) {
        expect(log).toHaveBeenCalledWith(expect.stringContaining('already sent to be attached'));
      }
      return f.handoffs.length;
    };
    expect(sent({})).toBe(0);
    expect(sent({ assets: ['aaaaaaaa'] })).toBe(1);
    for (const change of [{ sha: MB }, { run: 9 }, { fingerprint: '00000000' }]) expect(sent(change)).toBe(1);
    // a push or a shots run tries again
    const again = fake({ shots, body: recorded(record) });
    review(PR, { s, io: again.io });
    expect(again.handoffs).toHaveLength(1);
  });

  it('posts the old name too while the rule requires it, or when nothing says', () => {
    for (const oldName of [() => true, undefined]) {
      const f = ticked(answerable());
      f.io.oldName = oldName;
      review(PR, { s, io: f.io });
      const posts = f.calls.filter((c) => c.method === 'POST').map((c) => (c.body as { context: string }).context);
      expect(posts).toEqual(['PR / Visual changes', 'Visual changes']);
    }
  });
});

describe('slotKey', () => {
  const slot = (bot: string, state: string) => `<!-- describe:${bot}:${state} -->\n<!-- /describe:${bot}:${state} -->`;

  it("counts only visual review's own slots", () => {
    const own = slot('visual-review', 'home');
    const bare = '<!-- describe:visual-review -->';
    expect(slotKey(slot('gif', 'sheet'))).toBe('');
    expect(slotKey([own, slot('gif', 'sheet'), bare].join('\n'))).toBe(slotKey(own));
    const other = slot('visual-review', 'away');
    expect(slotKey(`${own}\n${other}`)).toBe(slotKey(`${other}\n${own}`));
  });
});
