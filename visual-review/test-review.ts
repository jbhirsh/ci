// What review's tests fake GitHub with.
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { PIXELS } from '../lib/pixels.ts';
import { marked } from './status.ts';
import { testPng } from '../lib/test-pixels.ts';
import { blocks } from '../describe/describe.ts';
import { recordLine } from './record.ts';
import type { Record as RecordLine } from './record.ts';
import { BOT, review } from './review.ts';
import { UPLOAD_FORMAT } from './review-types.ts';
import type { Handoff, Io } from './review-types.ts';
import { settings } from './settings.ts';
import type { Settings } from './settings.ts';

export const REPO = 'jbhirsh/app';
export const HEAD = 'a'.repeat(40);
export const BASE = 'b'.repeat(40);
export const MB = 'c'.repeat(40);
export const TICKED = '## Checklist\n\n- [x] **You:** Screens approved: tick once you have looked at the diff page';
export const OPEN = TICKED.replace('[x]', '[ ]');
/** An earlier result of this head, so the review isn't its first look. */
export const LOOKED = [
  {
    id: 7,
    context: 'Visual changes',
    state: 'failure',
    description: '1 screen changed: tick "Screens approved" [vr:abcdef12@1]',
    creator: { login: 'github-actions[bot]' },
  },
];
export const s = settings({ workflow: 'visual.yml', job: 'visual', folders: ['shots'] }) as Settings;
/** Main's push runs of a commit. */
export const pushed = (sha: string) =>
  `GET repos/${REPO}/actions/workflows/visual.yml/runs?event=push&branch=main&head_sha=${sha}&per_page=10`;
/** The successful runs by hand on main of a commit. */
export const byHand = (sha: string) =>
  `GET repos/${REPO}/actions/workflows/visual.yml/runs?event=workflow_dispatch&branch=main&head_sha=${sha}&status=success&per_page=20`;

/**
 * A fake GitHub: routes answer "METHOD route", each run's artifact holds shots, posts are recorded.
 */
const NOT_FOUND = new Error('gh: Not Found (HTTP 404)');
export function fake(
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
export const PR = { kind: 'pr', number: 5, run: 1 } as const;

/** A status of the Actions token's. */
export const actions = (state: string, description: string) => ({
  id: 1,
  context: 'Visual changes',
  state,
  description,
  creator: { login: 'github-actions[bot]' },
});

/**
 * A description whose visual-review block holds a record.
 */
export const recorded = (record: Partial<RecordLine>) =>
  blocks.write(
    'Mine.',
    BOT,
    `${recordLine({ sha: MB, fingerprint: '00000000', format: UPLOAD_FORMAT, layout: '00000000', run: 1, assets: [], ...record })}\ntable`,
  );

/** The first review's hand-off, for a record of the same result. */
export function firstResult() {
  const first = fake();
  review(PR, { s, io: first.io });
  const { record, pictures } = first.handoffs[0].handoff;
  return { ...record, assets: pictures.map((_, i) => `000${i}aaaa-1111`) };
}
