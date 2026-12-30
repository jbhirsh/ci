import { createHash } from 'node:crypto';
import { gifKey, gifRefs } from './before-after/gifs.ts';
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { enable } from '../dependabot-merge/enable.ts';
import { PIXELS } from '../lib/pixels.ts';
import { marked, readMark } from './status.ts';
import { testPng } from '../lib/test-pixels.ts';
import { blocks, SECTION, uploadMarker } from '../describe/describe.ts';
import { recordLine, slotKey } from './record.ts';
import { PAGE_MARK } from './table.ts';
import {
  BOT,
  checkBase,
  earlierResult,
  growth,
  HEADS_LOOKED_AT,
  pictureFile,
  review,
  UPLOAD_FORMAT,
} from './review.ts';
import { settings } from './settings.ts';
import type { Settings } from './settings.ts';
import type { Handoff, PageRequest, Io } from './review.ts';
import type { Record as RecordLine } from './record.ts';

const REPO = 'jbhirsh/app';
const HEAD = 'a'.repeat(40);
const BASE = 'b'.repeat(40);
const MB = 'c'.repeat(40);
const TICKED = '## Checklist\n\n- [x] **You:** Screens approved: tick once you have looked at the diff page';
const OPEN = TICKED.replace('[x]', '[ ]');
/** An earlier result of this head, so the review isn't its first look. */
const LOOKED = [
  {
    id: 7,
    context: 'Visual changes',
    state: 'failure',
    description: '1 screen changed: tick "Screens approved" [vr:abcdef12@1]',
    creator: { login: 'github-actions[bot]' },
  },
];
const s = settings({ workflow: 'visual.yml', job: 'visual', folders: ['shots'] }) as Settings;
/** Main's push runs of a commit. */
const pushed = (sha: string) =>
  `GET repos/${REPO}/actions/workflows/visual.yml/runs?event=push&branch=main&head_sha=${sha}&per_page=10`;
/** The successful runs by hand on main of a commit. */
const byHand = (sha: string) =>
  `GET repos/${REPO}/actions/workflows/visual.yml/runs?event=workflow_dispatch&branch=main&head_sha=${sha}&status=success&per_page=20`;
/** A run by hand's manifest: main's when it names no issue. */
const dispatched = (mockupIssue: number | null, sha = BASE) => ({
  version: 1,
  sha,
  base: sha,
  event: 'workflow_dispatch',
  mockupIssue,
});

/**
 * A fake GitHub: routes answer "METHOD route", each run's artifact holds shots, posts are recorded.
 */
const NOT_FOUND = new Error('gh: Not Found (HTTP 404)');

function fake(
  o: {
    routes?: Record<string, unknown>;
    shots?: Record<number, Record<string, Buffer> | null>;
    manifest?: Record<string, unknown>;
    author?: string;
    typename?: string;
    autoMerge?: unknown;
    headRef?: string;
    /** the PR's description as GraphQL gives it; default has the Screens approved box ticked */
    prBody?: string;
    conclusion?: string;
    prHead?: string;
    body?: string;
    pushed?: { beforeCommit?: { oid: string }; afterCommit?: { oid: string } }[];
    statuses?: unknown[];
    expired?: boolean;
    /** the manifests of runs besides run 1's, by run */
    manifests?: Record<number, Record<string, unknown>>;
  } = {},
) {
  const calls: { method: string; route: string; body?: unknown }[] = [];
  const handoffs: { handoff: Handoff; files: { name: string; bytes: Buffer }[] }[] = [];
  const enabled: number[] = [];
  const shots = o.shots ?? {
    1: { 'shots/a.png': testPng(10, 10, 5), 'shots/b.png': testPng() },
    2: { 'shots/a.png': testPng(), 'shots/b.png': testPng() },
  };
  const manifest = o.manifest ?? {
    version: 1,
    sha: HEAD,
    base: BASE,
    event: 'pull_request',
    mockupIssue: null,
  };
  const routes: Record<string, unknown> = {
    [`GET repos/${REPO}/actions/runs/1`]: {
      id: 1,
      head_sha: HEAD,
      conclusion: o.conclusion ?? 'success',
    },
    [`GET repos/${REPO}/pulls/5`]: { head: { sha: o.prHead ?? HEAD }, body: o.body ?? 'Mine.' },
    [`GET repos/${REPO}/pulls/5/commits?per_page=100&page=1`]: [{ sha: HEAD }],
    [`GET repos/${REPO}/compare/${BASE}...main`]: { status: 'ahead' },
    [`GET repos/${REPO}/compare/main...${HEAD}`]: { merge_base_commit: { sha: MB } },
    [`GET repos/${REPO}/compare/${MB}...${BASE}`]: { status: 'ahead' },
    [`GET repos/${REPO}/actions/workflows/visual.yml/runs?event=push&branch=main&head_sha=${BASE}&per_page=10`]: {
      workflow_runs: [{ id: 2, event: 'pull_request', status: 'completed' }],
    },
    [byHand(BASE)]: { workflow_runs: [] },
    [`GET repos/${REPO}/actions/runs/2/artifacts?per_page=100&page=1`]: { artifacts: [] },
    [`GET repos/${REPO}/issues/5/comments?per_page=100&page=1`]: [],
    [`GET repos/${REPO}/commits/${HEAD}/statuses?per_page=100&page=1`]: o.statuses ?? LOOKED,
    [`POST repos/${REPO}/statuses/${HEAD}`]: {},
    [`PATCH repos/${REPO}/pulls/5`]: {},
    [`GET repos/${REPO}/pulls/5/files?per_page=100&page=1`]: [],
    ...o.routes,
  };
  const io: Io = {
    repo: REPO,
    main: 'main',
    api: (method, route, body) => {
      calls.push({ method, route, body });
      const key = `${method} ${route}`;
      // an app with no exceptions file: any commit's is missing unless a test gives one
      if (!(key in routes) && route.startsWith(`repos/${REPO}/contents/visual-coverage.json?ref=`)) throw NOT_FOUND;
      if (!(key in routes)) throw new Error(`unexpected ${key}`);
      return routes[key];
    },
    graphql: () => ({
      repository: {
        pullRequest: {
          author: { login: o.author ?? 'jbhirsh', __typename: o.typename ?? 'User' },
          headRefName: o.headRef ?? 'claude/x',
          body: o.prBody ?? TICKED,
          state: 'OPEN',
          autoMergeRequest: o.autoMerge ?? null,
          timelineItems: { nodes: o.pushed ?? [] },
        },
      },
    }),
    artifact: (runId, dir) => {
      const tree = shots[runId];
      if (!tree) return o.expired ? 'expired' : 'none';
      for (const [file, bytes] of Object.entries(tree)) {
        mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
        writeFileSync(path.join(dir, file), bytes);
      }
      const m = runId === 1 ? manifest : o.manifests?.[runId];
      if (m) writeFileSync(path.join(dir, 'visual-shots.json'), JSON.stringify(m));
      return 'ok';
    },
    handoff: (handoff, files) => handoffs.push({ handoff, files }),
    uploader: 'jbhirsh',
    enable: (number) => {
      enabled.push(number);
      return 'enabled';
    },
    pixels: PIXELS,
    now: () => 1000,
    log: () => {},
    // the rule asks for the new name alone, unless a test says otherwise
    oldName: () => false,
  };
  // The verdict as a reader takes it: the mark, which rides on the link, back on its description.
  const posted = () => {
    const body = calls.find((c) => c.method === 'POST')?.body as
      { state: string; context: string; description: string; target_url: string } | undefined;
    if (!body) return undefined;
    const { target_url, ...rest } = body;
    return { ...rest, description: marked({ description: rest.description, target_url }) };
  };
  return { io, calls, handoffs, enabled, posted };
}

const PR = { kind: 'pr', number: 5, run: 1 } as const;

/** A status of the Actions token's. */
const actions = (state: string, description: string) => ({
  id: 1,
  context: 'Visual changes',
  state,
  description,
  creator: { login: 'github-actions[bot]' },
});

/**
 * A description whose visual-review block holds a record.
 */
const recorded = (record: Partial<RecordLine>) =>
  blocks.write(
    'Mine.',
    BOT,
    `${recordLine({ sha: MB, fingerprint: '00000000', format: UPLOAD_FORMAT, layout: '00000000', run: 1, assets: [], ...record })}\ntable`,
  );

/** The first review's hand-off, for a record of the same result. */
function firstResult() {
  const first = fake();
  review(PR, { s, io: first.io });
  const { record, pictures } = first.handoffs[0].handoff;
  return { ...record, assets: pictures.map((_, i) => `000${i}aaaa-1111`) };
}

describe('review', () => {
  it('compares, hands off the pictures and the table, and passes a change the owner ticked', () => {
    const f = fake();
    expect(review(PR, { s, io: f.io })).toBe(5);
    expect(f.handoffs).toHaveLength(1);
    const { handoff, files } = f.handoffs[0];
    expect(handoff).toMatchObject({
      version: 1,
      kind: 'pr',
      number: 5,
      head: HEAD,
      run: 1,
      record: { sha: HEAD, format: UPLOAD_FORMAT, run: 1 },
      pictures: ['01.png', '02.png', '03.png'],
      assets: [],
      legacy: [],
    });
    expect(handoff.record.fingerprint).toMatch(/^[0-9a-f]{8}$/);
    expect(files.map((x) => x.name)).toEqual(handoff.pictures);
    // The before picture is main's shot and the after picture the PR's.
    expect(files.some((x) => x.bytes.equals(testPng()))).toBe(true);
    expect(files.some((x) => x.bytes.equals(testPng(10, 10, 5)))).toBe(true);
    expect(handoff.section).toContain('Visual changes: 1 screen changed');
    // Each picture by its local path, for attach to swap for its link.
    for (const p of handoff.pictures) expect(handoff.section).toContain(`src="./${p}"`);
    expect(f.posted()).toEqual({
      state: 'success',
      context: 'PR / Visual changes',
      description: expect.stringMatching(
        /^1 screen changed, approved \[vr:[0-9a-f]{8}@1000\+t~[0-9a-f]{8}\]$/,
      ) as unknown,
    });
    expect(f.enabled).toEqual([]);
    expect(f.calls.some((c) => c.method === 'PATCH')).toBe(false);
  });

  it("posts with the other app's token when the rule takes the status from it, and warns without one", () => {
    for (const appToken of ['t', undefined]) {
      const f = fake();
      const sent: unknown[] = [];
      const lines: string[] = [];
      const api: Io['api'] = (method, route, body, options) => {
        if (method === 'POST') sent.push(options);
        return f.io.api(method, route, body);
      };
      review(PR, { s, io: { ...f.io, api, statusApp: () => 424242, appToken, log: (l) => lines.push(l) } });
      expect(sent).toEqual([appToken ? { token: appToken } : undefined]);
      expect(lines.some((l) => l.includes('::warning::'))).toBe(!appToken);
    }
  });

  it('posts with the Actions token when the rule names no other app, even with an app token', () => {
    for (const statusApp of [undefined, () => undefined]) {
      const f = fake();
      const sent: unknown[] = [];
      const api: Io['api'] = (method, route, body, options) => {
        if (method === 'POST') sent.push(options);
        return f.io.api(method, route, body);
      };
      review(PR, { s, io: { ...f.io, api, appToken: 't', ...(statusApp ? { statusApp } : {}) } });
      expect(sent).toEqual([undefined]);
    }
  });

  it('hands off where a small change is and a zoom of it, not the screens', () => {
    const f = fake({
      shots: {
        1: { 'shots/a.png': testPng(200, 100) },
        2: { 'shots/a.png': testPng(200, 100, 3) },
      },
    });
    review(PR, { s, io: f.io });
    // Each picture is a real PNG: the zoom's crop, 30x30 pixels, enlarged 7 times.
    const sizes = f.handoffs[0].files.map(({ bytes }) => {
      const png = PIXELS.read(bytes);
      return [png.width, png.height];
    });
    expect(sizes).toEqual([
      [642, 210],
      [160, 80],
    ]);
    expect(f.handoffs[0].handoff.section).toContain('<!-- describe-part:fold:open -->');
    expect(f.handoffs[0].handoff.section).toContain('| Where | Zoom: before, after, diff |');
  });

  it("uploads nothing for the record's result, even on a new head, and renders it from the record's links", () => {
    const record = firstResult();
    const f = fake({
      body: recorded(record),
      routes: { [`GET repos/${REPO}/commits/${MB}/statuses?per_page=100&page=1`]: [] },
    });
    review(PR, { s, io: f.io });
    const { handoff, files } = f.handoffs[0];
    expect(files).toEqual([]);
    expect(handoff.pictures).toEqual([]);
    expect(handoff.legacy).toEqual([]);
    expect(handoff.assets).toEqual(record.assets);
    expect(handoff.record).toEqual({ ...record, assets: undefined, run: 1 });
    expect(handoff.section).toContain('https://github.com/user-attachments/assets/0000aaaa-1111');
    expect(handoff.section).not.toContain('./0');
    expect(f.posted()?.state).toBe('success');
  });

  it('heads each screen with its name for a reader, on an upload and on a render from the record', () => {
    const state = 'route-rules-param-page-analyze-me-tab-game-end';
    const sidecar = Buffer.from(
      JSON.stringify({
        pngs: [`shots/${state}-phone.png`],
        path: '/rules/analyze-me',
        open: [
          { name: 'analyze-me', role: 'page' },
          { name: 'Fix #12 on www.a.b', role: 'tab' },
          { name: 'Game end', role: 'tab' },
        ],
      }),
    );
    const shot = `shots/${state}-phone.png`;
    const phones = settings({
      workflow: 'visual.yml',
      job: 'visual',
      folders: ['shots'],
      columns: [{ label: 'Phone', file: '{state}-phone.png' }],
    }) as Settings;
    const trees = {
      1: { [shot]: testPng(10, 10, 5), 'shots/coverage/shots-0.jsonl': sidecar },
      2: { [shot]: testPng() },
    };
    const first = fake({ shots: trees });
    review(PR, { s: phones, io: first.io });
    const { record, pictures, section } = first.handoffs[0].handoff;
    expect(section).toContain('<b>Analyze me, Fix #\u206012 on www\u2060.a.b, Game end</b>');
    expect(section).not.toContain(`<b>${state}</b>`);
    const again = fake({
      shots: trees,
      body: recorded({ ...record, assets: pictures.map((_, i) => `000${i}aaaa-1111`) }),
      routes: { [`GET repos/${REPO}/commits/${MB}/statuses?per_page=100&page=1`]: [] },
    });
    review(PR, { s: phones, io: again.io });
    expect(again.handoffs[0].handoff.pictures).toEqual([]);
    expect(again.handoffs[0].handoff.section).toContain('<b>Analyze me, Fix #\u206012 on www\u2060.a.b, Game end</b>');
  });

  it('asks for the before-and-after page, and leaves room for its link, where one can be uploaded', () => {
    const f = fake();
    const asked: PageRequest[] = [];
    f.io.page = (request) => asked.push(request);
    review(PR, { s, io: f.io });
    expect(asked).toHaveLength(1);
    expect(asked[0]).toMatchObject({ kind: 'pr', number: 5, run: 1, over: false });
    expect(asked[0].rows.length).toBeGreaterThan(0);
    expect(f.handoffs[0].handoff.section).toContain(PAGE_MARK);
  });

  it('asks for no page with no screen to show', () => {
    const same = { 'shots/a.png': testPng() };
    const f = fake({ body: recorded(firstResult()), shots: { 1: same, 2: same } });
    const asked: PageRequest[] = [];
    f.io.page = (request) => asked.push(request);
    review(PR, { s, io: f.io });
    expect(f.handoffs).toHaveLength(1);
    expect(asked).toEqual([]);
  });

  it("links the record's page where none can be uploaded, and keeps it in the record", () => {
    const record = { ...firstResult(), page: '7.8.2027-01-01' };
    const f = fake({
      body: recorded(record),
      routes: { [`GET repos/${REPO}/commits/${MB}/statuses?per_page=100&page=1`]: [] },
    });
    review(PR, { s, io: f.io });
    expect(f.handoffs[0].handoff.record.page).toBe(record.page);
    expect(f.handoffs[0].handoff.section).toContain('/actions/runs/7/artifacts/8)** (works until Jan 1).');
  });

  it('takes a page for gone on its last day, and asks for one only where one can be made', () => {
    const record = firstResult();
    for (const [until, asks] of [
      ['2027-01-16', 0],
      ['2027-01-15', 1],
    ] as const) {
      const f = fake({
        body: recorded({ ...record, page: `7.8.${until}` }),
        routes: { [`GET repos/${REPO}/commits/${MB}/statuses?per_page=100&page=1`]: [] },
      });
      f.io.now = () => Date.parse('2027-01-15T00:00:00Z') / 1000;
      const asked: PageRequest[] = [];
      f.io.page = (request) => asked.push(request);
      review(PR, { s, io: f.io });
      expect(asked).toHaveLength(asks);
    }
    const none = fake({ body: recorded(record) });
    review(PR, { s, io: none.io });
    expect(none.handoffs[0].handoff.section).not.toContain(PAGE_MARK);
  });

  it('asks for another page when the description shows other GIFs than the page holds', () => {
    const record = firstResult();
    const gif = '![GIF: pad after](https://github.com/user-attachments/assets/abcdef12-0000)';
    const key = gifKey(gifRefs(gif));
    for (const [page, body, asks] of [
      ['7.8.2027-03-01', '', 0],
      ['7.8.2027-03-01', gif, 1],
      [`7.8.2027-03-01.${key}`, gif, 0],
      [`7.8.2027-03-01.${key}`, '', 1],
    ] as const) {
      const f = fake({
        body: `${recorded({ ...record, page })}\n\n${body}`,
        routes: { [`GET repos/${REPO}/commits/${MB}/statuses?per_page=100&page=1`]: [] },
      });
      const asked: PageRequest[] = [];
      f.io.page = (request) => asked.push(request);
      review(PR, { s, io: f.io });
      expect(asked).toHaveLength(asks);
      if (asks) expect(asked[0].gifs).toEqual(gifRefs(body));
    }
  });

  it("keeps the record's page while GitHub still has it, and asks for another once it is gone", () => {
    const record = firstResult();
    for (const [until, asks] of [
      ['2027-01-01', 0],
      ['1969-01-01', 1],
    ] as const) {
      const f = fake({
        body: recorded({ ...record, page: `7.8.${until}` }),
        routes: { [`GET repos/${REPO}/commits/${MB}/statuses?per_page=100&page=1`]: [] },
      });
      const asked: PageRequest[] = [];
      f.io.page = (request) => asked.push(request);
      review(PR, { s, io: f.io });
      expect(asked).toHaveLength(asks);
      const { section } = f.handoffs[0].handoff;
      if (asks) expect(section).toContain(PAGE_MARK);
      else expect(section).toContain(`/actions/runs/7/artifacts/8)** (works until Jan 1).`);
    }
  });

  it('uploads again for a record that lost its links, an old format or another layout', () => {
    const record = firstResult();
    for (const other of [
      { assets: [] },
      { format: 3 },
      // The app changed what counts as minor.
      { layout: 'ffffffff' },
    ]) {
      const f = fake({ body: recorded({ ...record, ...other }) });
      review(PR, { s, io: f.io });
      expect(f.handoffs[0].handoff.pictures).toHaveLength(3);
      expect(f.handoffs[0].handoff.legacy).toEqual([]);
    }
  });

  describe('over the upload limit (ci#209)', () => {
    /** BoardGames' columns, labelled as `phone` and `desktop` say. */
    const boardGames = (phone = 'Phone') =>
      settings({
        workflow: 'visual.yml',
        job: 'visual',
        folders: ['shots'],
        columns: [
          { label: phone, file: '{state}-visual-phone-webkit-linux.png' },
          { label: 'Desktop', file: '{state}-visual-webkit-linux.png' },
        ],
      }) as Settings;
    /** 20 states moved, each light on the phone and desktop and dark on the desktop, and one new. A state's dark shot is `<state>-dark`. */
    const over = () => {
      const pr: Record<string, Buffer> = {};
      const main: Record<string, Buffer> = {};
      for (let i = 0; i < 20; i++) {
        for (const name of ['visual-phone-webkit', 'visual-webkit', 'dark-visual-webkit']) {
          const file = `shots/s${String(i).padStart(2, '0')}-${name}-linux.png`;
          pr[file] = testPng(10, 10, 5);
          main[file] = testPng();
        }
      }
      for (const name of ['visual-phone-webkit', 'visual-webkit', 'dark-visual-webkit']) {
        pr[`shots/zz-new-${name}-linux.png`] = testPng();
      }
      pr['shots/zz-new-dark-visual-phone-webkit-linux.png'] = testPng();
      return { 1: pr, 2: main };
    };
    const altOf = (section: string, picture: string) => {
      const at = section.indexOf(`src="./${picture}" alt="`);
      if (at < 0) return undefined;
      const from = at + `src="./${picture}" alt="`.length;
      return section.slice(from, section.indexOf('"', from));
    };

    it('hands off the dark views first, new ones before changed ones, and names the screens left out', () => {
      const f = fake({ shots: over() });
      review(PR, { s: boardGames(), io: f.io });
      const { handoff, files } = f.handoffs[0];
      expect(files).toHaveLength(50);
      // The new screen's dark phone, then its dark desktop, then each changed screen's dark row whole.
      expect([1, 2, 3, 4].map((i) => altOf(handoff.section, `0${i}.png`))).toEqual([
        'zz-new-dark, phone, after',
        'zz-new-dark, desktop, after',
        's00-dark, desktop, after',
        's00-dark, desktop, before',
      ]);
      expect(handoff.section).toContain('Visual changes: 21 screens changed');
      expect(handoff.section).toContain('pictures not shown.**');
      expect(handoff.section).toContain('actions/runs/1)');
      // A screen with no picture keeps a line of its own, saying so.
      expect(handoff.section).toMatch(/<b>S19<\/b> · [^\n]*\n\nNot shown, too many pictures\./);
    });

    it('tells the page that there are more pictures than a description takes', () => {
      const f = fake({ shots: over() });
      const asked: PageRequest[] = [];
      f.io.page = (request) => asked.push(request);
      review(PR, { s: boardGames(), io: f.io });
      expect(asked[0].over).toBe(true);
    });

    it('counts screens, not their views, in the status', () => {
      const f = fake({ shots: over() });
      review(PR, { s: boardGames(), io: f.io });
      expect(f.handoffs[0].handoff.section).toContain('Visual changes: 21 screens changed');
      expect(f.posted()?.description).toMatch(/^21 screens changed/);
    });

    /** What a run over the limit hands off, its pictures uploaded. */
    const uploaded = () => {
      const first = fake({ shots: over() });
      review(PR, { s: boardGames(), io: first.io });
      const { record, pictures } = first.handoffs[0].handoff;
      return { ...record, assets: pictures.map((_, i) => `${String(i).padStart(4, '0')}aaaa-1111`) };
    };

    it("reuses the record's links for the same pictures", () => {
      const same = fake({ shots: over(), body: recorded(uploaded()) });
      review(PR, { s: boardGames(), io: same.io });
      expect(same.handoffs[0].files).toEqual([]);
      expect(same.handoffs[0].handoff.section).toContain('pictures not shown.**');
    });

    it('uploads again once a renamed column changes which pictures show', () => {
      const record = uploaded();
      // A phone column no longer read as a phone's: the same result, other pictures.
      const renamed = fake({ shots: over(), body: recorded(record) });
      review(PR, { s: boardGames('Small'), io: renamed.io });
      expect(renamed.handoffs[0].files).toHaveLength(50);
      expect(renamed.handoffs[0].handoff.record.layout).not.toBe(record.layout);
    });

    it('lays out a result that fits as it did before', () => {
      const f = fake();
      review(PR, { s, io: f.io });
      // Today's hash: the minor share, then each change's file and kind.
      const before = createHash('sha256').update(`${s.minor}\nshots/a.png big`).digest('hex').slice(0, 8);
      expect(f.handoffs[0].handoff.record.layout).toBe(before);
    });

    /** `moved` shots changed and `fresh` new ones, named so they sort in that order. */
    const counted = (moved: number, fresh: number) => {
      const pr: Record<string, Buffer> = {};
      const main: Record<string, Buffer> = {};
      for (let i = 0; i < moved; i++) {
        pr[`shots/m${String(i).padStart(2, '0')}.png`] = testPng(10, 10, 5);
        main[`shots/m${String(i).padStart(2, '0')}.png`] = testPng();
      }
      for (let i = 0; i < fresh; i++) pr[`shots/n${i}.png`] = testPng();
      return { 1: pr, 2: main };
    };
    /** The layout a record made before ci#209 holds: the minor share, then each row's file and kind. */
    const oldLayout = (moved: number, fresh: number) =>
      createHash('sha256')
        .update(
          [
            String(s.minor),
            ...Array.from({ length: fresh }, (_, i) => `shots/n${i}.png big`),
            ...Array.from({ length: moved }, (_, i) => `shots/m${String(i).padStart(2, '0')}.png big`),
          ].join('\n'),
        )
        .digest('hex')
        .slice(0, 8);
    /** A record of these shots' first upload, holding `layout`. */
    const madeBefore = (shots: ReturnType<typeof counted>, layout: string) => {
      const first = fake({ shots });
      review(PR, { s, io: first.io });
      const { record, pictures } = first.handoffs[0].handoff;
      const assets = pictures.map((_, i) => `${String(i).padStart(4, '0')}aaaa-1111`);
      return recorded({ ...record, layout, assets });
    };

    it('reuses a record made before ci#209 at exactly the limit, as nothing it picks has changed', () => {
      // 16 moved shots of 3 pictures each and 2 new of 1: 50.
      const shots = counted(16, 2);
      const f = fake({ shots, body: madeBefore(shots, oldLayout(16, 2)) });
      review(PR, { s, io: f.io });
      expect(f.handoffs[0].files).toEqual([]);
      expect(f.handoffs[0].handoff.record.layout).toBe(oldLayout(16, 2));
    });

    it('uploads again for a record made before ci#209 over the limit, whose links follow the old order', () => {
      const shots = counted(17, 2);
      const f = fake({ shots, body: madeBefore(shots, oldLayout(17, 2)) });
      review(PR, { s, io: f.io });
      expect(f.handoffs[0].files).toHaveLength(50);
      expect(f.handoffs[0].handoff.record.layout).not.toBe(oldLayout(17, 2));
    });

    it('counts a screen left out for pictures once, when the table is also trimmed to fit', () => {
      // 60 new long-named screens, one shot each: 50 get pictures, and their rows overflow the
      // description.
      const pr: Record<string, Buffer> = {};
      const main: Record<string, Buffer> = {};
      // Shots no column takes are named by their path, which can be long.
      const deep = ['a', 'b', 'c', 'd'].map((c) => c.repeat(250)).join('/');
      const png = testPng();
      for (let i = 0; i < 60; i++) pr[`shots/${deep}/${String(i).padStart(2, '0')}.png`] = png;
      const f = fake({ shots: { 1: pr, 2: main } });
      review(PR, { s: boardGames(), io: f.io });
      const { section } = f.handoffs[0].handoff;
      const rows = section.match(/^<b>/gm)?.length ?? 0;
      const trimmed = Number(/(?<!\d)(\d+) more screens? changed, not shown/.exec(section)?.[1]);
      expect(section).toContain('Visual changes: 60 screens changed');
      expect(section).toContain('**10 pictures not shown.**');
      expect(trimmed).toBeGreaterThan(0);
      expect(rows + trimmed).toBe(60);
    });
  });

  it('uploads once in the new form for a PR whose table came from an upload comment, which attach hides', () => {
    const record = firstResult();
    const f = fake({
      routes: {
        [`GET repos/${REPO}/issues/5/comments?per_page=100&page=1`]: [
          {
            id: 70,
            node_id: 'N',
            user: { login: 'jbhirsh' },
            body: `${uploadMarker(BOT, MB)}\nfingerprint: ${record.fingerprint}\nformat: 3\nlayout: ${record.layout}\n\n${SECTION}\ntable`,
          },
          // Not BOT_PR_TOKEN's: it doesn't count.
          {
            id: 71,
            node_id: 'X',
            user: { login: 'someone' },
            body: `${uploadMarker(BOT, MB)}\n\n${SECTION}\ntable`,
          },
        ],
      },
    });
    review(PR, { s, io: f.io });
    expect(f.handoffs[0].handoff).toMatchObject({
      legacy: ['N'],
      record: { format: UPLOAD_FORMAT },
    });
    expect(f.handoffs[0].files).toHaveLength(3);
  });

  it('fails a changed screen whose description had no Screens approved box, and keeps the mark', () => {
    const f = fake({ prBody: 'Mine.' });
    review(PR, { s, io: f.io });
    expect(f.posted()?.state).toBe('failure');
    expect(f.posted()?.description).toMatch(/^1 screen changed: tick "Screens approved"/);
    expect(f.posted()?.description).toMatch(/\[vr:[0-9a-f]{8}@\d+\+t~[0-9a-f]{8}\]$/);
  });

  it('fails a changed screen while its box is open, and leaves the description alone', () => {
    const f = fake({ prBody: OPEN, body: OPEN });
    review(PR, { s, io: f.io });
    expect(f.posted()?.state).toBe('failure');
    expect(f.posted()?.description).toMatch(/^1 screen changed: tick "Screens approved"/);
    expect(f.calls.some((c) => c.method === 'PATCH')).toBe(false);
  });

  describe('the Screens approved box, there only when a screen changed', () => {
    const patched = (f: ReturnType<typeof fake>) =>
      (f.calls.find((c) => c.method === 'PATCH')?.body as { body: string } | undefined)?.body;

    it('is added, open, to a description without it', () => {
      const f = fake({ prBody: 'Mine.' });
      review(PR, { s, io: f.io });
      expect(patched(f)).toBe('Mine.\n\n## Checklist\n\n- [ ] **You:** Screens approved');
    });

    it('is taken out, ticked or not, when no screen changed', () => {
      const same = { 'shots/a.png': testPng() };
      const f = fake({ shots: { 1: same, 2: same }, prBody: TICKED, body: TICKED });
      review(PR, { s, io: f.io });
      expect(patched(f)).toBe('## Checklist\n\nNothing to do.');
      expect(f.posted()?.description).toBe('No visual changes');
    });

    it('is left as it is while there is no result', () => {
      const f = fake({ shots: { 1: null }, conclusion: 'failure', prBody: OPEN, body: OPEN });
      review(PR, { s, io: f.io });
      expect(f.calls.some((c) => c.method === 'PATCH')).toBe(false);
    });

    it("is left alone on a bot's PR", () => {
      const f = fake({ author: 'dependabot[bot]', typename: 'Bot' });
      review(PR, { s, io: f.io });
      expect(f.calls.some((c) => c.method === 'PATCH')).toBe(false);
    });
  });

  describe('what the coverage check asks (ci#317)', () => {
    const offered = (keys: string[]) =>
      Buffer.from(JSON.stringify({ offered: keys.map((key) => ({ key, steps: [] })) }));
    /** The head's shots offer a new screen the base's don't; `same` leaves the pictures alone. */
    const crawl = (same: boolean) => ({
      1: {
        'shots/a.png': same ? testPng() : testPng(10, 10, 5),
        'shots/b.png': testPng(),
        'coverage/offered-a.json': offered(['/', '/new']),
      },
      2: {
        'shots/a.png': testPng(),
        'shots/b.png': testPng(),
        'coverage/offered-a.json': offered(['/']),
      },
    });

    it('fails a new screen with no GIF, though its screens are approved', () => {
      const f = fake({ shots: crawl(false) });
      review(PR, { s, io: f.io });
      expect(f.posted()?.state).toBe('failure');
      expect(f.posted()?.description).toMatch(/^new: \/new has no GIF/);
      expect(f.posted()?.description).toMatch(/\[vr:[0-9a-f]{8}@\d+~[0-9a-f]{8}\]$/);
    });

    it('fails a PR with no changed screen too, marked so the head counts as looked at', () => {
      const f = fake({ shots: crawl(true), prBody: 'Mine.' });
      review(PR, { s, io: f.io });
      expect(f.posted()?.state).toBe('failure');
      expect(f.posted()?.description).toMatch(/^new: \/new has no GIF/);
      expect(readMark(f.posted()?.description)).not.toBeNull();
    });

    it('adds the No GIF needed box with what it would waive, and takes it out once a GIF has no use', () => {
      const f = fake({ shots: crawl(true), prBody: 'Mine.' });
      review(PR, { s, io: f.io });
      const patch = f.calls.find((c) => c.method === 'PATCH')?.body as { body: string };
      expect(patch.body).toContain('- [ ] **You:** No GIF needed: tick only if new: /new needs none');
      const stale = `${OPEN}\n- [ ] **You:** No GIF needed: old`;
      const g = fake({ prBody: stale, body: stale });
      review(PR, { s, io: g.io });
      expect((g.calls.find((c) => c.method === 'PATCH')?.body as { body: string }).body).toBe(OPEN);
    });

    it('passes once the owner ticked No GIF needed with a reason', () => {
      const body = `${TICKED}\n- [x] **You:** No GIF needed: only the crawl found it`;
      const f = fake({ shots: crawl(false), prBody: body, body });
      review(PR, { s, io: f.io });
      expect(f.posted()?.state).toBe('success');
      expect(f.posted()?.description).toMatch(/^1 screen changed, approved; GIF in place/);
    });

    it("opens every owner box on a head's first result, not only the screens one", () => {
      const ticked = `${TICKED}\n- [x] **You:** No GIF needed: old head`;
      const f = fake({ shots: crawl(false), statuses: [], prBody: ticked, body: ticked });
      review(PR, { s, io: f.io });
      expect(f.posted()?.state).toBe('failure');
      const patch = f.calls.find((c) => c.method === 'PATCH');
      expect(patch?.body).toEqual({ body: ticked.replaceAll('[x]', '[ ]') });
    });

    it("doesn't let the last head's waiver pass a new head with no changed screen", () => {
      const ticked = `${TICKED}\n- [x] **You:** No GIF needed: old head`;
      const f = fake({ shots: crawl(true), statuses: [], prBody: ticked, body: ticked });
      review(PR, { s, io: f.io });
      expect(f.posted()?.state).toBe('failure');
      expect(f.posted()?.description).toContain('has no GIF');
    });

    it("asks nothing of a bot's PR", () => {
      const f = fake({ shots: crawl(true), author: 'dependabot[bot]', typename: 'Bot' });
      review(PR, { s, io: f.io });
      expect(f.posted()?.description).toBe('No visual changes');
    });
  });

  it("opens the box again on a head's first result: a tick there is the last head's", () => {
    const f = fake({ statuses: [], prBody: TICKED, body: TICKED });
    review(PR, { s, io: f.io });
    expect(f.posted()?.state).toBe('failure');
    expect(f.posted()?.description).toMatch(/^1 screen changed: tick "Screens approved"/);
    const patch = f.calls.find((c) => c.method === 'PATCH');
    expect(patch?.body).toEqual({ body: OPEN });
  });

  it("opens a stale tick when main's shots only arrive on the second look", () => {
    const f = fake({
      statuses: [],
      prBody: TICKED,
      body: TICKED,
      routes: {
        [pushed(BASE)]: { workflow_runs: [{ id: 2, event: 'pull_request', status: 'in_progress' }] },
      },
    });
    let reads = 0;
    const api = f.io.api;
    f.io.api = (method, route, body) => {
      if (route.includes('event=push')) {
        return {
          workflow_runs: [{ id: 2, event: 'pull_request', status: ++reads === 1 ? 'in_progress' : 'completed' }],
        };
      }
      return api(method, route, body);
    };
    review(PR, { s, io: f.io });
    const posts = f.calls.filter((c) => c.method === 'POST');
    expect(posts.map((c) => (c.body as { state: string }).state)).toEqual(['pending', 'failure']);
    expect(f.calls.some((c) => c.method === 'PATCH')).toBe(true);
  });

  describe('a tick on the last head', () => {
    const files = [{ filename: 'src/a.ts', status: 'modified', sha: 's1', patch: '@@ -1 +1 @@\n+a' }];
    const BOTH = `${TICKED}\n- [x] **You:** No GIF needed: why`;
    /** What the last head's status said once ticked. */
    const approved = () => {
      const f = fake({ prBody: TICKED, body: TICKED });
      review(PR, { s, io: f.io });
      return f.posted()!.description;
    };
    /** A new head, MB the last one. */
    const rebased = (over: Parameters<typeof fake>[0] = {}, was = actions('success', approved())) =>
      fake({
        statuses: [],
        prBody: BOTH,
        body: BOTH,
        pushed: [{ beforeCommit: { oid: MB }, afterCommit: { oid: HEAD } }],
        ...over,
        routes: {
          [`GET repos/${REPO}/commits/${MB}/statuses?per_page=100&page=1`]: [was],
          [`GET repos/${REPO}/compare/${BASE}...${MB}`]: { files },
          [`GET repos/${REPO}/compare/${BASE}...${HEAD}`]: { files: [{ ...files[0], patch: '@@ -9 +9 @@\n+a' }] },
          ...over.routes,
        },
      });
    const patched = (f: ReturnType<typeof fake>) =>
      (f.calls.find((c) => c.method === 'PATCH')?.body as { body: string } | undefined)?.body;

    it('stands after a rebase that changed no picture, and only Screens approved does', () => {
      const f = rebased();
      const logged: string[] = [];
      f.io.log = (line) => logged.push(line);
      review(PR, { s, io: f.io });
      expect(f.posted()?.state).toBe('success');
      expect(f.posted()?.description).toMatch(/^1 screen changed, approved \[vr:/);
      expect(patched(f)).toBe(TICKED);
      expect(logged).toContain('visual-review: #5 is rebased, its pictures the same: Screens approved stays ticked');
      expect(logged.some((l) => l.includes('open again'))).toBe(false);
    });

    it('is opened when the push changed the code, a picture, or what main shows', () => {
      const code = rebased({ routes: { [`GET repos/${REPO}/compare/${BASE}...${HEAD}`]: { files: [] } } });
      const main = { 'shots/a.png': testPng(), 'shots/b.png': testPng() };
      const picture = rebased({ shots: { 1: { ...main, 'shots/a.png': testPng(10, 10, 6) }, 2: main } });
      const before = rebased({
        shots: {
          1: { ...main, 'shots/a.png': testPng(10, 10, 5) },
          2: { ...main, 'shots/a.png': testPng(10, 10, 7) },
        },
      });
      for (const f of [code, picture, before]) {
        review(PR, { s, io: f.io });
        expect(f.posted()?.state).toBe('failure');
        expect(patched(f)).toBe(OPEN);
      }
    });

    it('is opened when the last head was never approved, or can no longer be compared', () => {
      const unseen = rebased({}, actions('failure', approved().replace('changed, approved', 'changed: tick')));
      review(PR, { s, io: unseen.io });
      expect(patched(unseen)).toBe(OPEN);
      const gone = rebased();
      const { api } = gone.io;
      const logged: string[] = [];
      gone.io.log = (line) => logged.push(line);
      gone.io.api = (method, route, body) => {
        if (route.endsWith(`...${MB}`)) throw new Error('gone');
        return api(method, route, body);
      };
      review(PR, { s, io: gone.io });
      expect(patched(gone)).toBe(OPEN);
      expect(logged).toContain("visual-review: couldn't compare #5 with its last head: gone");
    });

    it('is not made for an open box', () => {
      const f = rebased({ prBody: OPEN, body: OPEN });
      review(PR, { s, io: f.io });
      expect(f.posted()?.state).toBe('failure');
      expect(f.calls.some((c) => c.route.includes(`...${MB}`))).toBe(false);
    });
  });

  it('opens the box before it marks the head, so a failed edit is tried again', () => {
    const f = fake({ statuses: [], prBody: TICKED, body: TICKED });
    review(PR, { s, io: f.io });
    expect(f.calls.findIndex((c) => c.method === 'PATCH')).toBeLessThan(f.calls.findIndex((c) => c.method === 'POST'));
  });

  it('opens nothing for a PR that moved on, and keeps a tick made on a head already looked at', () => {
    const moved = fake({ statuses: [], prBody: TICKED, body: TICKED });
    const api = moved.io.api;
    let reads = 0;
    moved.io.api = (method, route, body) => {
      const got = api(method, route, body);
      return method === 'GET' && route === `repos/${REPO}/pulls/5` && ++reads > 1
        ? { head: { sha: MB }, body: TICKED }
        : got;
    };
    review(PR, { s, io: moved.io });
    expect(moved.calls.some((c) => c.method === 'PATCH')).toBe(false);
    // The same head's later runs (the owner's tick edits the description) keep the tick.
    const again = fake({ prBody: TICKED, body: TICKED });
    review(PR, { s, io: again.io });
    expect(again.posted()?.state).toBe('success');
    expect(again.calls.some((c) => c.method === 'PATCH')).toBe(false);
  });

  it('passes a ticked change on a PR that merges itself, since the tick is the acceptance', () => {
    const f = fake({ autoMerge: { enabledAt: '1970-01-01T00:10:00Z' } });
    review(PR, { s, io: f.io });
    expect(f.posted()?.state).toBe('success');
  });

  it("asks a bot's PR for no Screens approved box", () => {
    const f = fake({ prBody: 'Bump.', typename: 'Bot' });
    review(PR, { s, io: f.io });
    const post = f.calls.find((c) => c.method === 'POST' && c.route.includes('/statuses/'));
    expect((post?.body as { state: string }).state).toBe('success');
  });

  it('hands off the summary alone when the screens went back to how main has them', () => {
    const same = { 'shots/a.png': testPng() };
    const f = fake({ shots: { 1: same, 2: same }, body: recorded(firstResult()) });
    review(PR, { s, io: f.io });
    const { handoff, files } = f.handoffs[0];
    expect(files).toEqual([]);
    expect(handoff.pictures).toEqual([]);
    expect(handoff.section).toMatch(/^Visual changes: none/);
  });

  it('trims a table too long for the description, counting its links at their full length', () => {
    const section = '<img src="./01.png"> <img src="./02.png"> <img src="./01.png">';
    // Two ids and commas, and each of three paths grown into a 79-character link.
    expect(growth(section, 2)).toBe(2 * 37 + 3 * (79 - 8));
  });

  it('takes no first look from a status anyone else posted', () => {
    const record = firstResult();
    const f = fake({
      prBody: TICKED,
      body: TICKED,
      statuses: [
        {
          id: 1,
          context: 'Visual changes',
          state: 'success',
          description: `x [vr:${record.fingerprint}@0]`,
          creator: { login: 'jbhirsh' },
        },
      ],
    });
    review(PR, { s, io: f.io });
    expect(f.posted()?.state).toBe('failure');
    expect(f.calls.some((c) => c.method === 'PATCH')).toBe(true);
  });

  it("never reads a head's first look from the description's record", () => {
    const record = firstResult();
    // A record naming a commit with a marked status: not this head's.
    const f = fake({
      statuses: [],
      prBody: TICKED,
      body: recorded({ ...record, sha: MB }),
      routes: {
        [`GET repos/${REPO}/commits/${MB}/statuses?per_page=100&page=1`]: [
          actions('success', `x [vr:${record.fingerprint}@0]`),
        ],
      },
    });
    review(PR, { s, io: f.io });
    expect(f.posted()?.state).toBe('failure');
  });

  it('posts nothing for a head the PR has moved on from', () => {
    const f = fake({ prHead: MB });
    expect(review(PR, { s, io: f.io })).toBe(5);
    expect(f.handoffs).toEqual([]);
    expect(f.posted()).toBeUndefined();
  });

  it('hands off nothing when nothing changed and nothing was shown before', () => {
    const same = { 'shots/a.png': testPng() };
    const f = fake({ shots: { 1: same, 2: same } });
    review(PR, { s, io: f.io });
    expect(f.handoffs).toEqual([]);
    expect(f.posted()?.description).toBe('No visual changes');
  });

  it("blocks a bot's PR with auto-merge on, and leaves turning it on to enable.ts", () => {
    const f = fake({
      typename: 'Bot',
      author: 'dependabot',
      headRef: 'dependabot/npm_and_yarn/x',
      autoMerge: { enabledAt: '2026-01-01T00:00:00Z', enabledBy: { login: 'github-actions' } },
    });
    review(PR, { s, io: f.io });
    expect(f.posted()?.state).toBe('failure');
    expect(f.enabled).toEqual([5]);
  });

  it("never reads auto-merge BOT_PR_TOKEN turned on, in the owner's name, as accepting a bot's change", () => {
    // enable.ts turns Dependabot's on with the owner's token, so GitHub names the owner. Here
    // that's after first showing (1000), so an owner's own PR would be accepted.
    const f = fake({
      typename: 'Bot',
      author: 'dependabot',
      headRef: 'dependabot/npm_and_yarn/x',
      autoMerge: { enabledAt: '1970-01-01T01:00:00Z', enabledBy: { login: 'jbhirsh' } },
    });
    review(PR, { s, io: f.io });
    expect(f.posted()?.state).toBe('failure');
    expect(f.posted()?.description).toMatch(/merges itself\. Turn auto-merge off to look/);
  });

  it("blocks a bot/* branch's PR the owner opened and set to merge", () => {
    // Everything but the branch reads as the owner's own PR: the bot guard alone holds it.
    const f = fake({
      headRef: 'bot/sync-files',
      autoMerge: { enabledAt: '1970-01-01T01:00:00Z', enabledBy: { login: 'jbhirsh' } },
    });
    review(PR, { s, io: f.io });
    expect(f.posted()?.state).toBe('failure');
    expect(f.posted()?.description).toMatch(/merges itself/);
    // The same PR on a branch of the owner's own, its box ticked, goes in.
    const own = fake({
      autoMerge: { enabledAt: '1970-01-01T01:00:00Z', enabledBy: { login: 'jbhirsh' } },
    });
    review(PR, { s, io: own.io });
    expect(own.posted()?.description).toMatch(/approved/);
  });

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
