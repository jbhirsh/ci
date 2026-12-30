// What the unit and integration tests of sync share.

import { mkdirSync, mkdtempSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { expect } from 'vitest';
import { writeFiles } from '../review/testApp.ts';
import { CI_ROOT } from './manifest.ts';
import { BRANCH } from './plan.ts';
import { publish } from './publish.ts';
import { prepare } from './prepare.ts';
import { fakeGitWorld } from './test-git.ts';
import type { Api } from '../lib/comment.ts';
import type { Graphql } from './merge.ts';
import type { Git } from './git.ts';
import type { Entry } from './test-git.ts';

export const CI_SHA = 'abcdef0123456789abcdef0123456789abcdef01';

export const TEMPLATE = readFileSync(path.join(CI_ROOT, '.github/pull_request_template.md'), 'utf8');

export const HELLO =
  'name: Hello\non: pull_request\njobs:\n  hello:\n    runs-on: ubuntu-latest\n    steps:\n      - run: echo hello\n';

export const SIFT_HELLO = HELLO.replace('on: pull_request', 'on: workflow_dispatch');

export const SETTINGS = '{\n  "autofix": {\n    "exempt": {\n      "PR changes": "data"\n    }\n  }\n}\n';

export const temps: string[] = [];

export const temp = () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'sync-'));
  temps.push(dir);
  return dir;
};

/**
 * A checkout of this repo holding a small manifest. It has the real template, and a workflow with a
 * companion and a sift variant.
 *
 * @param files more or other files
 */
export function ciRoot(files: Record<string, string> = {}) {
  const root = temp();
  writeFiles(root, {
    'sync/manifest.json': JSON.stringify({
      files: [
        {
          path: '.github/pull_request_template.md',
          source: '.github/pull_request_template.md',
          apps: ['BoardGames', 'fog-and-frontier', 'sift'],
        },
        {
          path: '.github/workflows/hello.yml',
          source: 'sync/callers/hello.yml',
          apps: ['BoardGames', 'fog-and-frontier', 'sift'],
          variants: {
            sift: { source: 'sync/variants/sift/hello.yml', why: 'sift runs it by hand' },
          },
          companions: [{ key: ['autofix', 'exempt', 'Hello'], value: 'says hello' }],
        },
      ],
      unsynced: [],
    }),
    '.github/pull_request_template.md': TEMPLATE,
    'sync/callers/hello.yml': HELLO,
    'sync/variants/sift/hello.yml': SIFT_HELLO,
    ...files,
  });
  return root;
}

export const world = fakeGitWorld();

export const git = world.gitIn;

/**
 * The app on "GitHub": a repository whose main holds these files. `commit` adds to it, and
 * `checkout` is a folder holding its main, as actions/checkout leaves one.
 */
export function appRemote(files: Record<string, Entry>) {
  const bare = temp();
  const url = `file://${bare}`;
  // The sync reaches it by its URL, the tests and the fake GitHub by its folder.
  const there = world.repo(url);
  world.alias(bare, there);
  const commit = (more: Record<string, Entry>, branch?: string) => there.commit(more, 'app', branch);
  const checkout = () => {
    const dir = temp();
    const head = there.resolve('main');
    for (const [file, { mode, sha }] of there.files(there.tree(head))) {
      const to = path.join(dir, file);
      mkdirSync(path.dirname(to), { recursive: true });
      if (mode === '120000') symlinkSync(there.data(sha).toString(), to);
      else writeFileSync(to, there.data(sha));
    }
    world.repo(dir).refs.set('refs/heads/main', head);
    world.repo(dir).take(there);
    return dir;
  };
  commit({ 'README.md': 'app\n', ...files });
  return { bare, url, commit, checkout, git, gitFor: world.gitIn };
}

export type Remote = ReturnType<typeof appRemote>;

/**
 * The fake GitHub API for one app, answering from its bare repository.
 */
export function fakeGitHub(repo: string, bare: string, gitOf = git) {
  const g = gitOf(bare);
  type FakePull = {
    number: number;
    node_id: string;
    draft: boolean;
    state: string;
    mergeable_state: string | null;
    auto_merge: unknown;
    title?: string;
    body?: string;
    /** the head's repository; null once its fork is deleted */
    headRepo?: string | null;
  };
  const pulls: Map<number, FakePull> = new Map();
  const calls: [string, string, unknown?][] = [];
  const mutations: { query: string; variables: Record<string, unknown>; branch: string }[] = [];
  const state = {
    threads: [] as unknown[],
    required: [] as string[],
    checkRuns: [] as unknown[],
    statuses: [] as unknown[],
    clean: false,
    /** A refusal enabling auto-merge gives, as GitHub words it. */
    refusal: null as string | null,
    refuseCreate: false,
    ruleTypes: ['required_status_checks', 'pull_request', 'code_scanning'],
    mergeable: null as string | null,
  };
  const branchHead = () => {
    try {
      return g(['rev-parse', `refs/heads/${BRANCH}`]).trim();
    } catch {
      return '';
    }
  };
  const pull = (n: number) => {
    const p = pulls.get(n) as NonNullable<ReturnType<typeof pulls.get>>;
    return { ...p, mergeable_state: state.mergeable, head: { sha: branchHead() } };
  };
  const openPulls = (r: string) => {
    expect(r).toContain('&base=main&');
    return [...pulls.values()]
      .filter((p) => p.state === 'open')
      .map((p) => ({
        number: p.number,
        body: p.body ?? null,
        head: { repo: p.headRepo === null ? null : { full_name: p.headRepo ?? repo } },
      }));
  };
  const createPull = (body: object) => {
    if (state.refuseCreate) throw new Error('HTTP 403: Resource not accessible by personal access token');
    const number = pulls.size + 1;
    pulls.set(number, {
      number,
      node_id: `PR_${number}`,
      draft: false,
      state: 'open',
      mergeable_state: null,
      auto_merge: null,
      ...body,
    });
    return { number };
  };
  const compared = (base: string, head: string) => {
    const mergeBase = g(['merge-base', base, head]).trim();
    const raw = g(['diff', '--raw', '--no-renames', '--abbrev=40', mergeBase, head]).trim();
    const files = raw
      ? raw.split('\n').map((line) => {
          const [meta, filename] = line.split('\t');
          const [, , , sha, letter] = meta.split(' ');
          const status = { A: 'added', M: 'modified', D: 'removed', T: 'changed' }[letter];
          return { filename, status, sha: letter === 'D' ? null : sha };
        })
      : [];
    return {
      ahead_by: Number(g(['rev-list', '--count', `${mergeBase}..${head}`]).trim()),
      behind_by: Number(g(['rev-list', '--count', `${head}..${base}`]).trim()),
      merge_base_commit: { sha: mergeBase },
      files,
    };
  };
  const listedTree = (sha: string) => ({
    tree: g(['ls-tree', sha])
      .trim()
      .split('\n')
      .map((line) => {
        const [meta, name] = line.split('\t');
        const [mode, type, object] = meta.split(' ');
        return { path: name, mode, type, sha: object };
      }),
  });
  const contents = (ref: string) => {
    try {
      return { content: Buffer.from(g(['show', `${ref}:.github/ci.json`])).toString('base64') };
    } catch {
      throw Object.assign(new Error('HTTP 404'), { status: 404 });
    }
  };
  /** The reads of what is in the repo: compares, commits, trees and the settings file. */
  const objects = (r: string) => {
    let m: RegExpExecArray | null;
    if ((m = /^compare\/(\w+)\.\.\.(\w+)$/.exec(r))) return compared(m[1], m[2]);
    if ((m = /^git\/commits\/(\w+)$/.exec(r))) return { tree: { sha: g(['rev-parse', `${m[1]}^{tree}`]).trim() } };
    if ((m = /^git\/trees\/(\w+)$/.exec(r))) return listedTree(m[1]);
    if ((m = /^contents\/\.github\/ci\.json\?ref=(\w+)$/.exec(r))) return contents(m[1]);
    throw new Error(`unexpected GET ${r}`);
  };
  const patchPull = (n: number, body: object) => {
    Object.assign(pulls.get(n) as object, body);
    return {};
  };
  const rules = () =>
    state.ruleTypes.map((type) =>
      type === 'required_status_checks'
        ? { type, parameters: { required_status_checks: state.required.map((context) => ({ context })) } }
        : { type },
    );
  const deleteBranch = () => {
    g(['update-ref', '-d', `refs/heads/${BRANCH}`]);
    return null;
  };
  type Route = [method: string, pattern: RegExp, answer: (match: RegExpExecArray, body: unknown) => unknown];
  const routes: Route[] = [
    ['GET', /^pulls\?head=/, (m) => openPulls(m.input)],
    ['GET', /^pulls\/(\d+)$/, (m) => pull(Number(m[1]))],
    ['POST', /^pulls$/, (_, body) => createPull(body as object)],
    ['PATCH', /^pulls\/(\d+)$/, (m, body) => patchPull(Number(m[1]), body as object)],
    ['PUT', /^pulls\/\d+\/merge$/, () => ({ merged: true })],
    ['POST', /^issues\/\d+\/comments$/, () => ({})],
    ['DELETE', new RegExp(`^git/refs/heads/${BRANCH}$`), deleteBranch],
    ['GET', /^(compare|git|contents)\//, (m) => objects(m.input)],
    ['GET', /^rules\/branches\/main/, rules],
    ['GET', /^commits\/\w+\/check-runs/, () => ({ check_runs: state.checkRuns })],
    ['GET', /^commits\/\w+\/status/, () => ({ statuses: state.statuses })],
  ];
  const api: Api = (method, route, body) => {
    calls.push([method, route, body]);
    const r = route.replace(`repos/${repo}/`, '');
    for (const [verb, pattern, answer] of routes) {
      const match = verb === method ? pattern.exec(r) : null;
      if (match) return answer(match, body);
    }
    throw new Error(`unexpected ${method} ${route}`);
  };
  const graphql: Graphql = (query, variables) => {
    if (query.includes('reviewThreads')) {
      return { repository: { pullRequest: { reviewThreads: { nodes: state.threads } } } };
    }
    mutations.push({ query, variables, branch: branchHead() });
    const p = pulls.get(Number(String(variables.id).replace('PR_', '')));
    if (query.includes('disablePullRequestAutoMerge')) {
      if (p) p.auto_merge = null;
      return {};
    }
    if (query.includes('addPullRequestReviewThreadReply') || query.includes('resolveReviewThread')) {
      return {};
    }
    if (state.clean) throw new Error('Pull request is in clean status');
    if (state.refusal) throw new Error(state.refusal);
    if (p) p.auto_merge = { merge_method: 'rebase' };
    return {};
  };
  return { api, graphql, pulls, calls, mutations, state, branchHead };
}

/**
 * Runs prepare on a fresh checkout of the app's main. Then publishes with the fake GitHub, as the
 * action's steps do.
 */
export async function run({
  app,
  ci,
  remote,
  github,
  token = 'secret',
  wrapGit = (g) => g,
  autoMerge = 'true',
  between = () => {},
}: {
  app: string;
  ci: string;
  remote: Remote;
  github: ReturnType<typeof fakeGitHub>;
  token?: string;
  autoMerge?: string;
  wrapGit?: (git: Git) => Git;
  /** runs after prepare and before publish, as main moving in between */
  between?: () => void;
}) {
  const checkout = remote.checkout();
  const out = temp();
  const installs: string[] = [];
  await prepare(
    { APP: app, APP_ROOT: checkout, SYNC_OUT: out, CI_SHA },
    { install: (root) => installs.push(root), format: (text) => Promise.resolve(text), ciRoot: ci, git: remote.gitFor },
  );
  between();
  const work = temp();
  const lines = publish(
    {
      APP: app,
      CI_SHA,
      GH_TOKEN: token,
      SYNC_OUT: out,
      RUN_URL: 'https://run',
      AUTO_MERGE: autoMerge,
    },
    {
      api: github.api,
      graphql: github.graphql,
      git: wrapGit(remote.gitFor(work)),
      remote: remote.url,
      ciRoot: ci,
    },
  );
  return { lines, installs, work };
}

/** The app's checkout, its remote and a fake GitHub, and the env of its steps. */
export function setup(
  extra: Record<string, string> = {},
  files: Record<string, string> = { '.github/workflows/hello.yml': 'old\n' },
) {
  const ci = ciRoot();
  const remote = appRemote(files);
  const github = fakeGitHub('jbhirsh/BoardGames', remote.bare);
  const checkout = remote.checkout();
  const env = {
    APP: 'BoardGames',
    APP_ROOT: checkout,
    SYNC_OUT: temp(),
    CI_SHA,
    GH_TOKEN: 't',
    ...extra,
  };
  const deps = { api: github.api, graphql: github.graphql, remote: remote.url, ciRoot: ci, gitFor: git };
  return { ci, remote, github, checkout, env, deps };
}

export type Failure = Error & { done: string[]; cause: Error };

/** An API whose compare also lists a file the sync doesn't write. */
export const withExtraFile =
  (inner: Api): Api =>
  (method, route, body) => {
    const answer = inner(method, route, body);
    if (!route.includes('/compare/')) return answer;
    const c = answer as { files: unknown[] };
    return { ...c, files: [...c.files, { filename: 'package.json', status: 'modified', sha: 'x' }] };
  };
