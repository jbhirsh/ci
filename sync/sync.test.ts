// The sync against a git remote and a fake GitHub API. A repository stands in for the app on
// GitHub. PRs, compares and trees are read from it, so the guard checks what was pushed.
//
// The repositories are in memory (test-git.ts), which test-git.test.ts holds to real git. The last
// block runs a few syncs on real git.

import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { importOnly, runAsScript } from '../lib/test-script.ts';
import { writeFiles } from '../review/testApp.ts';
import { CI_ROOT } from './manifest.ts';
import { BRANCH, blobSha } from './plan.ts';
import {
  appOf,
  check,
  contentProblems,
  dryRun,
  ghGraphql,
  gitIn,
  guard,
  main,
  planFor,
  prepare,
  publish,
  readPrepared,
  SECRET,
} from './sync.ts';
import { loadManifest, resolve } from './manifest.ts';
import { fakeGitWorld, PERSON } from './test-git.ts';
import type { Api } from '../lib/comment.ts';
import type { Git, Graphql } from './sync.ts';
import type { Entry } from './test-git.ts';

const CI_SHA = 'abcdef0123456789abcdef0123456789abcdef01';
const TEMPLATE = readFileSync(path.join(CI_ROOT, '.github/pull_request_template.md'), 'utf8');
const HELLO =
  'name: Hello\non: pull_request\njobs:\n  hello:\n    runs-on: ubuntu-latest\n    steps:\n      - run: echo hello\n';
const SIFT_HELLO = HELLO.replace('on: pull_request', 'on: workflow_dispatch');
const SETTINGS = '{\n  "autofix": {\n    "exempt": {\n      "PR changes": "data"\n    }\n  }\n}\n';

const temps: string[] = [];
const temp = () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'sync-'));
  temps.push(dir);
  return dir;
};
afterEach(() => {
  for (const dir of temps.splice(0)) rmSync(dir, { recursive: true, force: true });
});

/**
 * A checkout of this repo holding a small manifest. It has the real template, and a workflow with a
 * companion and a sift variant.
 *
 * @param files more or other files
 */
function ciRoot(files: Record<string, string> = {}) {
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

const world = fakeGitWorld();
const git = world.gitIn;

/**
 * The app on "GitHub": a repository whose main holds these files. `commit` adds to it, and
 * `checkout` is a folder holding its main, as actions/checkout leaves one.
 */
function appRemote(files: Record<string, Entry>) {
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

type Remote = ReturnType<typeof appRemote>;

/**
 * The fake GitHub API for one app, answering from its bare repository.
 */
function fakeGitHub(repo: string, bare: string, gitOf = git) {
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
  const api: Api = (method, route, body) => {
    calls.push([method, route, body]);
    const r = route.replace(`repos/${repo}/`, '');
    let m;
    if (method === 'GET' && r.startsWith('pulls?head=')) {
      expect(r).toContain('&base=main&');
      return [...pulls.values()]
        .filter((p) => p.state === 'open')
        .map((p) => ({
          number: p.number,
          body: p.body ?? null,
          head: { repo: p.headRepo === null ? null : { full_name: p.headRepo ?? repo } },
        }));
    }
    if (method === 'GET' && (m = /^pulls\/(\d+)$/.exec(r))) return pull(Number(m[1]));
    if (method === 'POST' && r === 'pulls') {
      if (state.refuseCreate) throw new Error('HTTP 403: Resource not accessible by personal access token');
      const number = pulls.size + 1;
      pulls.set(number, {
        number,
        node_id: `PR_${number}`,
        draft: false,
        state: 'open',
        mergeable_state: null,
        auto_merge: null,
        ...(body as object),
      });
      return { number };
    }
    if (method === 'PATCH' && (m = /^pulls\/(\d+)$/.exec(r))) {
      Object.assign(pulls.get(Number(m[1])) as object, body);
      return {};
    }
    if (method === 'PUT' && /^pulls\/\d+\/merge$/.test(r)) return { merged: true };
    if (method === 'POST' && /^issues\/\d+\/comments$/.test(r)) return {};
    if (method === 'DELETE' && r === `git/refs/heads/${BRANCH}`) {
      g(['update-ref', '-d', `refs/heads/${BRANCH}`]);
      return null;
    }
    if (method === 'GET' && (m = /^compare\/(\w+)\.\.\.(\w+)$/.exec(r))) {
      const [, base, head] = m;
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
    }
    if (method === 'GET' && (m = /^git\/commits\/(\w+)$/.exec(r))) {
      return { tree: { sha: g(['rev-parse', `${m[1]}^{tree}`]).trim() } };
    }
    if (method === 'GET' && (m = /^git\/trees\/(\w+)$/.exec(r))) {
      const tree = g(['ls-tree', m[1]])
        .trim()
        .split('\n')
        .map((line) => {
          const [meta, name] = line.split('\t');
          const [mode, type, sha] = meta.split(' ');
          return { path: name, mode, type, sha };
        });
      return { tree };
    }
    if (method === 'GET' && (m = /^contents\/\.github\/ci\.json\?ref=(\w+)$/.exec(r))) {
      try {
        return { content: Buffer.from(g(['show', `${m[1]}:.github/ci.json`])).toString('base64') };
      } catch {
        throw Object.assign(new Error('HTTP 404'), { status: 404 });
      }
    }
    if (method === 'GET' && r.startsWith('rules/branches/main')) {
      return state.ruleTypes.map((type) =>
        type === 'required_status_checks'
          ? {
              type,
              parameters: {
                required_status_checks: state.required.map((context) => ({ context })),
              },
            }
          : { type },
      );
    }
    if (method === 'GET' && /^commits\/\w+\/check-runs/.test(r)) return { check_runs: state.checkRuns };
    if (method === 'GET' && /^commits\/\w+\/status/.test(r)) return { statuses: state.statuses };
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
async function run({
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
    { install: (root) => installs.push(root), format: async (text) => text, ciRoot: ci, git: remote.gitFor },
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

/**
 * The commits the sync branch holds on top of `base`, oldest first.
 */
const branchCommits = (bare: string, base: string) =>
  git(bare)(['log', '--reverse', '--format=%P|%s', `${base}..refs/heads/${BRANCH}`])
    .trim()
    .split('\n');

const onBranch = (bare: string, file: string) => git(bare)(['show', `refs/heads/${BRANCH}:${file}`]);

describe('publish', () => {
  it('opens one PR with a commit per file, byte-identical, auto-merge bound to its head', async () => {
    const ci = ciRoot();
    const remote = appRemote({
      '.github/pull_request_template.md': 'an old template\n',
      '.github/workflows/hello.yml': 'name: Hello\n# old\n',
      '.github/ci.json': SETTINGS,
    });
    const base = git(remote.bare)(['rev-parse', 'main']).trim();
    const github = fakeGitHub('jbhirsh/BoardGames', remote.bare);
    const { lines, installs } = await run({ app: 'BoardGames', ci, remote, github });

    const commits = branchCommits(remote.bare, base);
    expect(commits.map((c) => c.split('|')[1])).toEqual([
      'Sync .github/pull_request_template.md with jbhirsh/ci',
      'Sync .github/workflows/hello.yml with jbhirsh/ci',
    ]);
    // One parent each: never a merge commit.
    expect(commits.every((c) => !c.split('|')[0].includes(' '))).toBe(true);
    expect(onBranch(remote.bare, '.github/pull_request_template.md')).toBe(TEMPLATE);
    expect(onBranch(remote.bare, '.github/workflows/hello.yml')).toBe(HELLO);
    // An updated file brings no companion, so ci.json and Prettier are untouched.
    expect(onBranch(remote.bare, '.github/ci.json')).toBe(SETTINGS);
    expect(installs).toEqual([]);

    expect([...github.pulls.values()]).toHaveLength(1);
    const [pr] = github.pulls.values();
    expect(pr.title).toBe('Sync shared files with jbhirsh/ci');
    expect(pr.body).toContain('| <code>.github/workflows/hello.yml</code> | updated |');
    expect(pr.body).toContain('([run](https://run))');
    expect(github.mutations).toHaveLength(1);
    expect(github.mutations[0].query).toContain('mergeMethod: REBASE');
    expect(github.mutations[0].variables).toEqual({ id: 'PR_1', head: github.branchHead() });
    // A head pushed this run has no results yet: no check is read.
    expect(github.calls.some(([, route]) => route.includes('check-runs'))).toBe(false);
    expect(lines).toEqual([
      expect.stringMatching(/^BoardGames: pushed bot\/sync-files at \w{7}, 2 commit\(s\) on \w{7}\.$/),
      'BoardGames: opened #1.',
      `BoardGames: #1: auto-merge is on for ${github.branchHead().slice(0, 7)}.`,
    ]);
  });

  it('changes nothing when run again', async () => {
    const ci = ciRoot();
    const remote = appRemote({ '.github/workflows/hello.yml': 'old\n' });
    const github = fakeGitHub('jbhirsh/BoardGames', remote.bare);
    await run({ app: 'BoardGames', ci, remote, github });
    const head = github.branchHead();
    const { lines } = await run({ app: 'BoardGames', ci, remote, github });
    expect(github.branchHead()).toBe(head);
    expect(github.pulls.size).toBe(1);
    expect(github.mutations).toHaveLength(1);
    expect(lines).toEqual(['BoardGames: #1 already holds these files; left as it is.']);
  });

  it('force-pushes a newer source to the same PR, with auto-merge off while it does', async () => {
    const ci = ciRoot();
    const remote = appRemote({ '.github/workflows/hello.yml': 'old\n' });
    const github = fakeGitHub('jbhirsh/BoardGames', remote.bare);
    await run({ app: 'BoardGames', ci, remote, github });
    const first = github.branchHead();
    writeFileSync(path.join(ci, 'sync/callers/hello.yml'), `${HELLO}# newer\n`);
    const { lines } = await run({ app: 'BoardGames', ci, remote, github });
    expect(github.branchHead()).not.toBe(first);
    expect(onBranch(remote.bare, '.github/workflows/hello.yml')).toBe(`${HELLO}# newer\n`);
    expect(github.pulls.size).toBe(1);
    const [, off, on] = github.mutations;
    expect(off.query).toContain('disablePullRequestAutoMerge');
    expect(off.branch).toBe(first);
    expect(on.variables.head).toBe(github.branchHead());
    expect(lines).toContain("BoardGames: rewrote #1's description.");
  });

  it('closes the PR, with a comment, and deletes its branch once nothing differs', async () => {
    const ci = ciRoot();
    const remote = appRemote({ '.github/workflows/hello.yml': 'old\n' });
    const github = fakeGitHub('jbhirsh/BoardGames', remote.bare);
    await run({ app: 'BoardGames', ci, remote, github });
    remote.commit({
      '.github/workflows/hello.yml': HELLO,
      '.github/pull_request_template.md': TEMPLATE,
    });
    const { lines } = await run({ app: 'BoardGames', ci, remote, github });
    expect(lines).toEqual(['BoardGames: closed #1: every synced file matches jbhirsh/ci again.']);
    expect(github.pulls.get(1)?.state).toBe('closed');
    expect(github.branchHead()).toBe('');
    const comment = github.calls.find(([method, route]) => method === 'POST' && route.endsWith('/comments'));
    expect(JSON.stringify(comment?.[2])).toContain('nothing left to sync');
    // And then there is nothing to do.
    expect((await run({ app: 'BoardGames', ci, remote, github })).lines).toEqual([
      'BoardGames: every synced file matches jbhirsh/ci; no PR open.',
    ]);
  });

  it("writes an app's variant, and shows why in the PR", async () => {
    const ci = ciRoot();
    const remote = appRemote({ '.github/workflows/hello.yml': HELLO });
    const github = fakeGitHub('jbhirsh/sift', remote.bare);
    await run({ app: 'sift', ci, remote, github });
    expect(onBranch(remote.bare, '.github/workflows/hello.yml')).toBe(SIFT_HELLO);
    expect(github.pulls.get(1)?.body).toContain(
      "- `.github/workflows/hello.yml` is this app's variant: sift runs it by hand",
    );
  });

  it('adds a file with its companion key in the same commit, through Prettier only then', async () => {
    const ci = ciRoot();
    const remote = appRemote({
      '.github/pull_request_template.md': TEMPLATE,
      '.github/ci.json': SETTINGS,
    });
    const base = git(remote.bare)(['rev-parse', 'main']).trim();
    const github = fakeGitHub('jbhirsh/BoardGames', remote.bare);
    const { installs } = await run({ app: 'BoardGames', ci, remote, github });
    expect(installs).toHaveLength(1);
    expect(branchCommits(remote.bare, base)).toHaveLength(1);
    const files = git(remote.bare)(['show', '--name-only', '--format=', `refs/heads/${BRANCH}`]);
    expect(files.trim().split('\n')).toEqual(['.github/ci.json', '.github/workflows/hello.yml']);
    expect(JSON.parse(onBranch(remote.bare, '.github/ci.json'))).toEqual({
      autofix: { exempt: { 'PR changes': 'data', Hello: 'says hello' } },
    });
    expect(github.pulls.get(1)?.body).toContain('`.github/ci.json` gains `autofix.exempt.Hello`');
  });

  it('deletes a retired file in a commit of its own', async () => {
    const ci = ciRoot();
    const manifest = path.join(ci, 'sync/manifest.json');
    const held = JSON.parse(readFileSync(manifest, 'utf8'));
    held.retired = [{ path: '.github/workflows/old.yml', apps: ['BoardGames'], why: 'merged into another' }];
    writeFileSync(manifest, JSON.stringify(held));
    const remote = appRemote({
      '.github/pull_request_template.md': TEMPLATE,
      '.github/workflows/hello.yml': HELLO,
      '.github/workflows/old.yml': 'name: Old\n',
    });
    const base = git(remote.bare)(['rev-parse', 'main']).trim();
    const github = fakeGitHub('jbhirsh/BoardGames', remote.bare);
    await run({ app: 'BoardGames', ci, remote, github });
    expect(branchCommits(remote.bare, base)).toHaveLength(1);
    expect(git(remote.bare)(['diff', '--name-status', base, `refs/heads/${BRANCH}`]).trim()).toBe(
      'D\t.github/workflows/old.yml',
    );
    // The same head again: the branch holds exactly what it should.
    const { lines } = await run({ app: 'BoardGames', ci, remote, github });
    expect(lines).toEqual(['BoardGames: #1 already holds these files; left as it is.']);
  });

  it('refuses a template of the wrong shape before anything is pushed', async () => {
    const ci = ciRoot({ '.github/pull_request_template.md': '## Goal\n' });
    const remote = appRemote({});
    const github = fakeGitHub('jbhirsh/BoardGames', remote.bare);
    await expect(run({ app: 'BoardGames', ci, remote, github })).rejects.toThrow(
      /refusing to sync files that fail their checks:\n {2}- \.github\/pull_request_template\.md: /,
    );
    expect(github.branchHead()).toBe('');
    expect(github.calls).toEqual([]);
  });

  it('refuses an empty token before running anything', () => {
    let ran = 0;
    expect(() =>
      publish(
        { APP: 'sift', CI_SHA, GH_TOKEN: '', SYNC_OUT: '/nowhere' },
        {
          api: () => ran++,
          graphql: () => ran++,
          git: () => String(ran++),
        },
      ),
    ).toThrow(`${SECRET} is empty`);
    expect(ran).toBe(0);
  });

  it('names a missing Workflows permission when GitHub refuses the push, and changes nothing', async () => {
    const ci = ciRoot();
    const remote = appRemote({});
    const github = fakeGitHub('jbhirsh/fog-and-frontier', remote.bare);
    const wrapGit =
      (g: Git): Git =>
      (args, options) => {
        if (args.includes('push')) {
          throw Object.assign(new Error('git push failed'), {
            stderr:
              '! [remote rejected] bot/sync-files (refusing to allow a Personal Access Token to create or update workflow `.github/workflows/hello.yml` without `workflow` scope)',
          });
        }
        return g(args, options);
      };
    await expect(run({ app: 'fog-and-frontier', ci, remote, github, wrapGit })).rejects.toThrow(
      'BOT_PR_TOKEN lacks the Workflows permission on jbhirsh/fog-and-frontier, which a push of a workflow file needs: give the token Workflows read and write there. Nothing was pushed.',
    );
    expect(github.pulls.size).toBe(0);
    expect(github.branchHead()).toBe('');
  });

  it('names a token that may not push at all, and passes other failures on', async () => {
    const ci = ciRoot();
    const remote = appRemote({});
    const github = fakeGitHub('jbhirsh/sift', remote.bare);
    const refusing = (stderr: string) => (g: Git) =>
      ((args, options) => {
        if (args.includes('push')) throw Object.assign(new Error('git push failed'), { stderr });
        return g(args, options);
      }) as Git;
    await expect(
      run({
        app: 'sift',
        ci,
        remote,
        github,
        wrapGit: refusing('remote: Permission to jbhirsh/sift.git denied to x.\nfatal: ... 403'),
      }),
    ).rejects.toThrow(
      "BOT_PR_TOKEN can't push to jbhirsh/sift: give the token Contents, Pull requests and Workflows read and write",
    );
    await expect(run({ app: 'sift', ci, remote, github, wrapGit: refusing('stale info') })).rejects.toThrow(
      'git push failed',
    );
  });

  it('reads a refusal in what git said, not in the SHAs of its command line', async () => {
    const ci = ciRoot();
    const remote = appRemote({});
    const github = fakeGitHub('jbhirsh/sift', remote.bare);
    // A lost lease as git reports it, for a pushed SHA holding "403".
    const sha = '403a46816b7f7b50995de90beff86dc7678051fc';
    const refusing = (stderr: string) => (g: Git) =>
      ((args, options) => {
        if (!args.includes('push')) return g(args, options);
        throw Object.assign(
          new Error(
            `Command failed: git push --atomic --force-with-lease=refs/heads/${BRANCH}: ` +
              `${remote.url} ${sha}:refs/heads/${BRANCH}\n${stderr}`,
          ),
          { stderr },
        );
      }) as Git;
    const stale = ` ! [rejected]        ${sha} -> ${BRANCH} (stale info)\n`;
    await expect(run({ app: 'sift', ci, remote, github, wrapGit: refusing(stale) })).rejects.toThrow(/stale info/);
    const forbidden =
      "fatal: unable to access 'https://github.com/jbhirsh/sift.git/': The requested URL returned error: 403\n";
    await expect(run({ app: 'sift', ci, remote, github, wrapGit: refusing(forbidden) })).rejects.toThrow(
      "BOT_PR_TOKEN can't push to jbhirsh/sift",
    );
  });

  it('never overwrites a branch that moved after it was read', async () => {
    const ci = ciRoot();
    const remote = appRemote({ '.github/workflows/hello.yml': 'old\n' });
    const github = fakeGitHub('jbhirsh/sift', remote.bare);
    const other = remote.commit({ 'theirs.txt': 'pushed by someone else\n' });
    const wrapGit =
      (g: Git): Git =>
      (args, options) => {
        const out = g(args, options);
        // Someone pushes the branch between the sync's read and its push.
        if (args[0] === 'ls-remote' && args.includes(`refs/heads/${BRANCH}`)) {
          git(remote.bare)(['update-ref', `refs/heads/${BRANCH}`, other]);
        }
        return out;
      };
    await expect(run({ app: 'sift', ci, remote, github, wrapGit })).rejects.toThrow(/stale info/);
    expect(github.branchHead()).toBe(other);
  });

  it('leaves a PR whose branch already holds the files when only the base moved', async () => {
    const ci = ciRoot();
    const remote = appRemote({ '.github/workflows/hello.yml': 'old\n' });
    const github = fakeGitHub('jbhirsh/BoardGames', remote.bare);
    await run({ app: 'BoardGames', ci, remote, github });
    const head = github.branchHead();
    remote.commit({ 'other.txt': 'unrelated\n' });
    github.state.mergeable = 'clean';
    const { lines } = await run({ app: 'BoardGames', ci, remote, github });
    expect(github.branchHead()).toBe(head);
    expect(lines).toEqual(['BoardGames: #1 already holds these files; left as it is.']);
  });

  it.each(['behind', 'dirty'])('rebuilds a %s branch from the app’s head', async (mergeable) => {
    const ci = ciRoot();
    const remote = appRemote({ '.github/workflows/hello.yml': 'old\n' });
    const github = fakeGitHub('jbhirsh/sift', remote.bare);
    await run({ app: 'sift', ci, remote, github });
    const newMain = remote.commit({ 'other.txt': 'unrelated\n' });
    github.state.mergeable = mergeable;
    await run({ app: 'sift', ci, remote, github });
    expect(git(remote.bare)(['merge-base', 'main', `refs/heads/${BRANCH}`]).trim()).toBe(newMain);
    expect(github.pulls.size).toBe(1);
  });

  it('turns auto-merge on for a kept PR that lost it, after the guard', async () => {
    const ci = ciRoot();
    const remote = appRemote({ '.github/workflows/hello.yml': 'old\n' });
    const github = fakeGitHub('jbhirsh/BoardGames', remote.bare);
    await run({ app: 'BoardGames', ci, remote, github });
    (github.pulls.get(1) as { auto_merge: unknown }).auto_merge = null;
    remote.commit({ 'other.txt': 'unrelated\n' });
    const { lines } = await run({ app: 'BoardGames', ci, remote, github });
    expect(lines).toEqual([`BoardGames: #1: auto-merge is on for ${github.branchHead().slice(0, 7)}.`]);
  });

  it('merges at once, bound to the head, when GitHub says there is nothing to wait for', async () => {
    const ci = ciRoot();
    const remote = appRemote({ '.github/workflows/hello.yml': 'old\n' });
    const github = fakeGitHub('jbhirsh/BoardGames', remote.bare);
    github.state.clean = true;
    const { lines } = await run({ app: 'BoardGames', ci, remote, github });
    const merge = github.calls.find(([method]) => method === 'PUT');
    expect(merge).toEqual([
      'PUT',
      'repos/jbhirsh/BoardGames/pulls/1/merge',
      { sha: github.branchHead(), merge_method: 'rebase' },
    ]);
    expect(lines.at(-1)).toMatch(/nothing to wait for, so merged \w{7}\.$/);
  });

  it('passes on a failure to turn auto-merge on that is not about a clean PR', async () => {
    const ci = ciRoot();
    const remote = appRemote({ '.github/workflows/hello.yml': 'old\n' });
    const github = fakeGitHub('jbhirsh/BoardGames', remote.bare);
    const graphql: Graphql = (query, variables) => {
      if (query.includes('enablePullRequestAutoMerge')) throw new Error('Auto merge is not allowed');
      return github.graphql(query, variables);
    };
    await expect(run({ app: 'BoardGames', ci, remote, github: { ...github, graphql } })).rejects.toThrow(
      'Auto merge is not allowed',
    );
  });

  it("names GitHub's reason, which gh puts on stderr, not the command that failed", async () => {
    const ci = ciRoot();
    const remote = appRemote({ '.github/workflows/hello.yml': 'old\n' });
    const github = fakeGitHub('jbhirsh/BoardGames', remote.bare);
    const graphql: Graphql = (query, variables) => {
      if (!query.includes('enablePullRequestAutoMerge')) return github.graphql(query, variables);
      throw Object.assign(new Error('Command failed: gh api graphql --input -'), {
        stderr: 'gh: Rebase merges are not allowed on this repository\n',
      });
    };
    await expect(run({ app: 'BoardGames', ci, remote, github: { ...github, graphql } })).rejects.toThrow(
      '(gh: Rebase merges are not allowed on this repository)',
    );
  });

  it('leaves a draft without auto-merge', async () => {
    const ci = ciRoot();
    const remote = appRemote({ '.github/workflows/hello.yml': 'old\n' });
    const github = fakeGitHub('jbhirsh/BoardGames', remote.bare);
    await run({ app: 'BoardGames', ci, remote, github });
    const pr = github.pulls.get(1) as { draft: boolean; auto_merge: unknown };
    pr.draft = true;
    pr.auto_merge = null;
    writeFileSync(path.join(ci, 'sync/callers/hello.yml'), `${HELLO}# newer\n`);
    const { lines } = await run({ app: 'BoardGames', ci, remote, github });
    expect(lines.at(-1)).toBe('BoardGames: #1 is a draft, so auto-merge stays off until it is marked ready.');
    expect(github.mutations.filter((m) => m.query.includes('enable'))).toHaveLength(1);
  });

  it('fails naming an unresolved review thread, after doing its work', async () => {
    const ci = ciRoot();
    const remote = appRemote({ '.github/workflows/hello.yml': 'old\n' });
    const github = fakeGitHub('jbhirsh/sift', remote.bare);
    github.state.threads = [
      {
        isResolved: false,
        path: '.github/workflows/pr-description.yml',
        line: 7,
        // a comment whose author has since deleted their account
        comments: { nodes: [{ author: null }] },
      },
    ];
    const failed = await run({ app: 'sift', ci, remote, github }).catch((error) => error);
    expect(failed.message).toBe(
      'sift: bot/sync-files is blocked: unresolved review thread on .github/workflows/pr-description.yml:7',
    );
    expect(failed.done).toContain('sift: opened #1.');
    expect(github.pulls.size).toBe(1);
  });

  it('names a thread whose author is gone', async () => {
    const ci = ciRoot();
    const remote = appRemote({ '.github/workflows/hello.yml': 'old\n' });
    const github = fakeGitHub('jbhirsh/sift', remote.bare);
    github.state.threads = [
      {
        id: 'T',
        isResolved: false,
        path: 'a.yml',
        line: 4,
        comments: { nodes: [{ url: 'u', author: null, body: 'x' }] },
      },
    ];
    await expect(run({ app: 'sift', ci, remote, github })).rejects.toThrow('unresolved review thread on a.yml:4 (u)');
  });

  it("answers and resolves CodeQL's expected unpinned-tag thread, and still names any other", async () => {
    const ci = ciRoot();
    const remote = appRemote({ '.github/workflows/hello.yml': 'old\n' });
    const github = fakeGitHub('jbhirsh/sift', remote.bare);
    const pin = (path: string, author = 'github-advanced-security') => ({
      id: `T_${path}`,
      isResolved: false,
      path,
      line: 4,
      comments: {
        nodes: [
          {
            url: 'u',
            author: { login: author },
            body: '## CodeQL / Unpinned tag for a non-immutable Action or reusable workflow\n\nx',
          },
        ],
      },
    });
    github.state.threads = [pin('.github/workflows/a.yml'), pin('.github/workflows/b.yml', 'someone')];
    const failed = await run({ app: 'sift', ci, remote, github }).catch((error) => error);
    expect(failed.message).toBe(
      'sift: bot/sync-files is blocked: unresolved review thread on .github/workflows/b.yml:4 (u)',
    );
    expect(failed.done).toContain(
      'sift: #1: answered and resolved CodeQL\'s expected "unpinned tag" thread(s) on .github/workflows/a.yml.',
    );
    const resolved = github.mutations.filter((m) => m.query.includes('resolveReviewThread'));
    expect(resolved.map((m) => m.variables.id)).toEqual(['T_.github/workflows/a.yml']);
    const replies = github.mutations.filter((m) => m.query.includes('addPullRequestReviewThreadReply'));
    expect(String(replies[0].variables.body)).toContain('Generated by [Claude Code]');
  });

  it('fails naming a failed required check on a head it did not push, never a pending one', async () => {
    const ci = ciRoot();
    const remote = appRemote({ '.github/workflows/hello.yml': 'old\n' });
    const github = fakeGitHub('jbhirsh/sift', remote.bare);
    await run({ app: 'sift', ci, remote, github });
    github.state.required = ['Lint, Typecheck & Unit Test', 'E2E Tests (Maestro)'];
    github.state.checkRuns = [
      { id: 1, name: 'Lint, Typecheck & Unit Test', status: 'completed', conclusion: 'failure' },
      { id: 2, name: 'E2E Tests (Maestro)', status: 'in_progress', conclusion: null },
    ];
    await expect(run({ app: 'sift', ci, remote, github })).rejects.toThrow(
      /^sift: bot\/sync-files is blocked: required check "Lint, Typecheck & Unit Test" failed$/,
    );
    github.state.checkRuns = [{ id: 3, name: 'E2E Tests (Maestro)', status: 'queued', conclusion: null }];
    expect((await run({ app: 'sift', ci, remote, github })).lines).toEqual([
      'sift: #1 already holds these files; left as it is.',
    ]);
  });

  it('fails when the guard refuses what GitHub holds, leaving auto-merge off', async () => {
    const ci = ciRoot();
    const remote = appRemote({ '.github/workflows/hello.yml': 'old\n' });
    const github = fakeGitHub('jbhirsh/BoardGames', remote.bare);
    const api: Api = (method, route, body) => {
      const answer = github.api(method, route, body);
      if (!route.includes('/compare/')) return answer;
      const c = answer as { files: unknown[] };
      return {
        ...c,
        files: [...c.files, { filename: 'package.json', status: 'modified', sha: 'x' }],
      };
    };
    await expect(run({ app: 'BoardGames', ci, remote, github: { ...github, api } })).rejects.toThrow(
      /^BoardGames: the guard refused bot\/sync-files at \w{7}; auto-merge is off:\n {2}- package.json is not a file the sync writes$/,
    );
    expect(github.pulls.size).toBe(0);
    expect(github.mutations).toEqual([]);
  });
});

describe('guard', () => {
  const content = Buffer.from('name: x\n');
  /**
   * A fake API answering the compare and the trees of one commit pair.
   *
   * @param compareAnswer
   * @param modes head modes by path
   * @param baseMode every file's mode at the base
   */
  const api = (compareAnswer: object, modes: Record<string, string> = {}, baseMode = '100644') =>
    ((_method, route) => {
      if (route.includes('/compare/')) return compareAnswer;
      if (route.includes('/git/commits/')) return { tree: { sha: route.endsWith('head') ? 'th' : 'tb' } };
      const head = route.endsWith('/th') || route.endsWith('/thw');
      if (route.endsWith('/th') || route.endsWith('/tb')) {
        return {
          tree: [
            { path: 'w', mode: '040000', type: 'tree', sha: head ? 'thw' : 'tbw' },
            { path: 'f', mode: '100644', type: 'blob', sha: 'x' },
          ],
        };
      }
      return {
        tree: Object.entries({ 'w/a.yml': '100644', 'w/b.yml': '100644', ...modes })
          .filter(([file]) => head || file !== 'w/new.yml')
          .map(([file, mode]) => ({
            path: file.slice(2),
            mode: head ? (modes[file] ?? mode) : baseMode,
            type: 'blob',
            sha: 'x',
          })),
      };
    }) as Api;
  const expected = new Map([['w/a.yml', content]]);
  const ok = {
    ahead_by: 1,
    behind_by: 0,
    files: [{ filename: 'w/a.yml', status: 'modified', sha: blobSha(content) }],
  };
  const args = {
    repo: 'jbhirsh/sift',
    base: 'base',
    head: 'head',
    commits: 1,
    expected,
    settingsBefore: '',
    companions: [],
  };

  it('passes only the files meant, byte-identical, in their mode', () => {
    expect(guard({ ...args, api: api(ok) })).toEqual([]);
  });

  it('refuses a file outside the manifest, a missing one, or other bytes', () => {
    expect(
      guard({
        ...args,
        api: api({ ...ok, files: [{ filename: 'w/b.yml', status: 'modified', sha: 'y' }] }),
      }),
    ).toEqual(['w/b.yml is not a file the sync writes', 'w/a.yml is missing from the branch']);
    expect(guard({ ...args, api: api({ ...ok, files: [{ ...ok.files[0], sha: 'other' }] }) })).toEqual([
      'w/a.yml is not byte-identical to its source',
    ]);
  });

  it('refuses a rename, a deletion or a mode change', () => {
    for (const file of [
      { ...ok.files[0], status: 'renamed', previous_filename: 'w/old.yml' },
      { ...ok.files[0], status: 'removed' },
      { ...ok.files[0], status: 'changed' },
    ]) {
      expect(guard({ ...args, api: api({ ...ok, files: [file] }) })[0]).toBe(
        `w/a.yml is ${file.status}: only an added or modified file is synced`,
      );
    }
    expect(guard({ ...args, api: api(ok, { 'w/a.yml': '100755' }) })).toEqual([
      'w/a.yml has mode 100755, not 100644 (a plain file)',
    ]);
  });

  it('refuses a file that is a link at both ends, its mode unchanged', () => {
    expect(guard({ ...args, api: api(ok, { 'w/a.yml': '120000' }, '120000') })).toEqual([
      'w/a.yml has mode 120000, not 120000 (a plain file)',
    ]);
  });

  it('refuses a new file that is a link', () => {
    const added = {
      ahead_by: 1,
      behind_by: 0,
      files: [{ filename: 'w/new.yml', status: 'added', sha: blobSha(content) }],
    };
    expect(
      guard({
        ...args,
        expected: new Map([['w/new.yml', content]]),
        api: api(added, { 'w/new.yml': '120000' }),
      }),
    ).toEqual(['w/new.yml has mode 120000, not 100644 (a plain file)']);
  });

  it('refuses a branch with other commits, or behind its base', () => {
    expect(guard({ ...args, api: api({ ...ok, ahead_by: 2, behind_by: 1 }) })).toEqual([
      'the branch is 2 commit(s) ahead and 1 behind its base, not 1 and 0',
    ]);
  });

  it('holds ci.json to the companion keys', () => {
    const companions = [{ key: ['autofix', 'exempt', 'Hello'], value: 'hi' }];
    const after = Buffer.from('{\n  "a": 1,\n  "autofix": { "exempt": { "Hello": "hi" } },\n  "b": 2\n}\n');
    const files = [{ filename: '.github/ci.json', status: 'modified', sha: blobSha(after) }];
    const answer = ((_m, route) => {
      if (route.includes('/compare/')) return { ahead_by: 1, behind_by: 0, files };
      if (route.includes('/git/commits/')) return { tree: { sha: 't' } };
      if (route.endsWith('/t')) return { tree: [{ path: '.github', mode: '040000', type: 'tree', sha: 'g' }] };
      return { tree: [{ path: 'ci.json', mode: '100644', type: 'blob', sha: 'x' }] };
    }) as Api;
    expect(
      guard({
        ...args,
        api: answer,
        expected: new Map([['.github/ci.json', after]]),
        settingsBefore: '{\n  "a": 1\n}\n',
        companions,
      }),
    ).toEqual(['.github/ci.json in the sync PR changes more than the companion keys (autofix.exempt.Hello)']);
  });
});

describe('check', () => {
  const here = () => CI_SHA;
  const api = ({ head = CI_SHA, runs = 1 }: { head?: string; runs?: number } = {}): Api & {
    calls: string[];
  } => {
    const calls: string[] = [];
    const fn = ((_method: string, route: string) => {
      calls.push(route);
      return route.endsWith('commits/main') ? { sha: head } : { total_count: runs };
    }) as Api & { calls: string[] };
    fn.calls = calls;
    return fn;
  };

  it('refuses an empty token before reading anything, naming the secret and what it needs', () => {
    const fake = api();
    expect(() => check({ TOKEN_SET: 'false', CI_SHA }, fake, here)).toThrow(
      'BOT_PR_TOKEN is empty: add it as an Actions secret of jbhirsh/ci, a fine-grained token on jbhirsh/BoardGames, jbhirsh/fog-and-frontier, jbhirsh/sift with Contents, Pull requests and Workflows read and write, and Checks and Commit statuses read. Nothing was changed in any app.',
    );
    expect(fake.calls).toEqual([]);
  });

  it('refuses a commit that is no full SHA, or whose CI has not passed', () => {
    expect(() => check({ TOKEN_SET: 'true', CI_SHA: 'main' }, api(), here)).toThrow('CI_SHA must be a full commit SHA');
    const fake = api({ runs: 0 });
    expect(() => check({ TOKEN_SET: 'true', CI_SHA }, fake, here)).toThrow(
      "CI hasn't passed on jbhirsh/ci@abcdef0 (its push to main)",
    );
    expect(fake.calls[1]).toBe(
      `repos/jbhirsh/ci/actions/workflows/ci.yml/runs?head_sha=${CI_SHA}&branch=main&event=push&status=success&per_page=1`,
    );
  });

  it('skips a commit main has moved past, and goes on from main’s passing head', () => {
    expect(check({ TOKEN_SET: 'true', CI_SHA }, api({ head: 'f'.repeat(40) }), here)).toEqual({
      go: false,
      message:
        "jbhirsh/ci@abcdef0 is not main's head (fffffff; this checkout of main: abcdef0), so nothing is synced: a run from main's head syncs, after its CI passes or when dispatched on main.",
    });
    // The workflow checks main out. A checkout past the event's commit, or another branch's
    // dispatch, syncs nothing.
    expect(check({ TOKEN_SET: 'true', CI_SHA }, api(), () => 'e'.repeat(40)).go).toBe(false);
    expect(check({ TOKEN_SET: 'true', CI_SHA }, api(), here)).toEqual({
      go: true,
      message: 'Syncing from jbhirsh/ci@abcdef0, whose CI passed.',
    });
  });
});

describe('prepare and readPrepared', () => {
  it('needs a folder to write to and a known app', async () => {
    await expect(prepare({ APP: 'sift' }, { install: () => {} })).rejects.toThrow('SYNC_OUT names no folder');
    await expect(prepare({ APP: 'nope', SYNC_OUT: temp() }, { install: () => {} })).rejects.toThrow(
      'the app must be one of BoardGames, fog-and-frontier, sift, not "nope"',
    );
    expect(() => appOf(undefined)).toThrow('not ""');
  });

  it('refuses what prepare would not write', () => {
    const dir = temp();
    const file = path.join(dir, 'prepared.json');
    for (const [value, message] of [
      [[], 'is not what prepare writes'],
      [{ appSha: 'main', settings: {} }, 'prepared.json appSha must be a full commit SHA'],
      [{ appSha: `x${CI_SHA}`, settings: {} }, 'prepared.json appSha must be a full commit SHA'],
      [{ appSha: `${CI_SHA}0`, settings: {} }, 'prepared.json appSha must be a full commit SHA'],
      [{ appSha: CI_SHA, settings: [] }, 'settings must map paths to text'],
      [{ appSha: CI_SHA, settings: { a: 1 } }, 'settings must map paths to text'],
    ] as [unknown, string][]) {
      writeFileSync(file, JSON.stringify(value));
      expect(() => readPrepared(file)).toThrow(message);
    }
    writeFileSync(file, JSON.stringify({ appSha: CI_SHA, settings: { a: 'x' } }));
    expect(readPrepared(file)).toEqual({ appSha: CI_SHA, settings: { a: 'x' } });
  });

  it('refuses to publish a companion that prepare wrote no settings for', async () => {
    const ci = ciRoot();
    const remote = appRemote({});
    const out = temp();
    writeFileSync(
      path.join(out, 'prepared.json'),
      JSON.stringify({ appSha: git(remote.bare)(['rev-parse', 'main']).trim(), settings: {} }),
    );
    const github = fakeGitHub('jbhirsh/BoardGames', remote.bare);
    expect(() =>
      publish(
        { APP: 'BoardGames', CI_SHA, GH_TOKEN: 't', SYNC_OUT: out },
        {
          api: github.api,
          graphql: github.graphql,
          git: git(temp()),
          remote: remote.url,
          ciRoot: ci,
        },
      ),
    ).toThrow('prepare wrote no .github/ci.json for .github/workflows/hello.yml, which adds companions');
  });
});

describe('contentProblems', () => {
  it("passes this repo's template, for every app", () => {
    for (const app of ['BoardGames', 'fog-and-frontier', 'sift']) {
      expect(contentProblems(resolve(loadManifest(), app), CI_ROOT)).toEqual([]);
    }
  });
});

describe('dryRun and main', () => {
  it('prints the PR the sync would open, or that there is none', () => {
    const ci = ciRoot();
    const app = temp();
    writeFiles(app, {
      '.github/workflows/hello.yml': 'old\n',
      '.github/workflows/other.yml': 'name: [',
    });
    const lines = dryRun('BoardGames', app, ci);
    expect(lines[0]).toBe(
      'BoardGames: would open or update one PR from bot/sync-files, "Sync shared files with jbhirsh/ci", with 2 commit(s):',
    );
    expect(lines.at(-1)).toContain('## Checklist');
    writeFiles(app, {
      '.github/workflows/hello.yml': HELLO,
      '.github/pull_request_template.md': TEMPLATE,
    });
    expect(dryRun('BoardGames', app, ci)).toEqual(['BoardGames: every synced file matches jbhirsh/ci; no PR.']);
  });

  it('runs each step from the command line, with its exit code', async () => {
    const ci = ciRoot();
    const remote = appRemote({ '.github/workflows/hello.yml': 'old\n' });
    const github = fakeGitHub('jbhirsh/BoardGames', remote.bare);
    const output = path.join(temp(), 'output');
    const log: string[] = [];
    const deps = {
      api: github.api,
      graphql: github.graphql,
      gitFor: world.gitIn,
      remote: remote.url,
      ciRoot: ci,
      install: () => {},
    };

    const checkApi = ((_m, route) => (route.endsWith('commits/main') ? { sha: CI_SHA } : { total_count: 1 })) as Api;
    expect(
      await main(['check'], { TOKEN_SET: 'true', CI_SHA, GITHUB_OUTPUT: output }, (l) => log.push(l), {
        ...deps,
        api: checkApi,
        checkedOut: () => CI_SHA,
      }),
    ).toBe(0);
    expect(readFileSync(output, 'utf8')).toBe('go=true\n');

    const checkout = remote.checkout();
    const out = temp();
    const env = {
      APP: 'BoardGames',
      APP_ROOT: checkout,
      SYNC_OUT: out,
      CI_SHA,
      GH_TOKEN: 't',
      RUNNER_TEMP: temp(),
    };
    expect(await main(['prepare'], env, (l) => log.push(l), deps)).toBe(0);
    expect(await main(['publish'], env, (l) => log.push(l), deps)).toBe(0);
    expect(log).toContain('BoardGames: opened #1.');

    expect(await main(['dry-run', 'BoardGames', checkout], {}, (l) => log.push(l), deps)).toBe(0);
    expect(await main(['nothing'], {}, (l) => log.push(l))).toBe(2);
    expect(log.at(-1)).toBe('usage: node sync/sync.ts check | prepare | publish | dry-run <app> <app dir>');
  });

  it('prints each line of a failure as an error, after what it did', async () => {
    const log: string[] = [];
    expect(await main(['check'], { TOKEN_SET: 'false' }, (l) => log.push(l))).toBe(1);
    expect(log[0]).toMatch(/^::error::BOT_PR_TOKEN is empty/);

    const ci = ciRoot();
    const remote = appRemote({ '.github/workflows/hello.yml': 'old\n' });
    const github = fakeGitHub('jbhirsh/BoardGames', remote.bare);
    github.state.threads = [
      { isResolved: false, path: 'a.yml', line: 1 },
      { isResolved: false, path: 'b.yml', line: 2 },
    ];
    const checkout = remote.checkout();
    const out = temp();
    const env = {
      APP: 'BoardGames',
      APP_ROOT: checkout,
      SYNC_OUT: out,
      CI_SHA,
      GH_TOKEN: 't',
      RUNNER_TEMP: temp(),
    };
    const deps = {
      api: github.api,
      graphql: github.graphql,
      gitFor: world.gitIn,
      remote: remote.url,
      ciRoot: ci,
      install: () => {},
    };
    await main(['prepare'], env, () => {}, deps);
    log.length = 0;
    expect(await main(['publish'], env, (l) => log.push(l), deps)).toBe(1);
    expect(log.slice(-3)).toEqual([
      expect.stringMatching(/auto-merge is on/),
      '::error::BoardGames: bot/sync-files is blocked: unresolved review thread on a.yml:1',
      '::error::BoardGames: bot/sync-files is blocked: unresolved review thread on b.yml:2',
    ]);
  });
});

describe('gitIn', () => {
  it('raises a refusal with what git said, not printed past the caller', () => {
    const stderr = expect.stringContaining('not a git repository');
    expect(() => gitIn(temp())(['rev-parse', 'HEAD'])).toThrow(expect.objectContaining({ stderr }));
  });

  it('leaves out the GIT_* a hook set, so a test never acts on this repository', () => {
    const dir = temp();
    mkdirSync(path.join(dir, 'x'));
    process.env.GIT_DIR = path.join(dir, 'not-a-repo');
    try {
      gitIn(dir)(['init', '-q']);
    } finally {
      delete process.env.GIT_DIR;
    }
    expect(gitIn(dir)(['rev-parse', '--is-inside-work-tree']).trim()).toBe('true');
  });
});

describe('publish, in the cases review found', () => {
  it('names a PR GitHub calls blocked with every check passed and no thread, and main’s rules', async () => {
    const ci = ciRoot();
    const remote = appRemote({ '.github/workflows/hello.yml': 'old\n' });
    const github = fakeGitHub('jbhirsh/BoardGames', remote.bare);
    await run({ app: 'BoardGames', ci, remote, github });
    github.state.mergeable = 'blocked';
    github.state.required = ['ci'];
    github.state.checkRuns = [{ id: 1, name: 'ci', status: 'completed', conclusion: 'success' }];
    await expect(run({ app: 'BoardGames', ci, remote, github })).rejects.toThrow(
      "BoardGames: bot/sync-files is blocked: GitHub says it is blocked with every required check passed and no review thread open: look at its merge box; main's rules are required_status_checks, pull_request, code_scanning",
    );
    // A check still running is no cause, and nor is the state it leaves.
    github.state.checkRuns = [{ id: 2, name: 'ci', status: 'in_progress', conclusion: null }];
    expect((await run({ app: 'BoardGames', ci, remote, github })).lines).toEqual([
      'BoardGames: #1 already holds these files; left as it is.',
    ]);
  });

  it('leaves the PR for a person, with auto-merge off, when the run says so', async () => {
    const ci = ciRoot();
    const remote = appRemote({ '.github/workflows/hello.yml': 'old\n' });
    const github = fakeGitHub('jbhirsh/BoardGames', remote.bare);
    const { lines } = await run({ app: 'BoardGames', ci, remote, github, autoMerge: 'false' });
    expect(lines.at(-1)).toBe("BoardGames: #1 is left for a person to merge: this run's auto-merge is off.");
    expect(github.mutations).toEqual([]);
    // A PR whose auto-merge an earlier run turned on has it turned off.
    (github.pulls.get(1) as { auto_merge: unknown }).auto_merge = {
      merge_method: 'rebase',
    };
    await run({ app: 'BoardGames', ci, remote, github, autoMerge: 'false' });
    expect(github.mutations.map((m) => m.query.includes('disablePullRequestAutoMerge'))).toEqual([true]);
    expect(github.pulls.get(1)?.auto_merge).toBeNull();
  });

  it.each(['unstable', 'has_hooks', 'clean'])(
    'merges at once, bound to the head, when GitHub says the PR is in %s status',
    async (status) => {
      const ci = ciRoot();
      const remote = appRemote({ '.github/workflows/hello.yml': 'old\n' });
      const github = fakeGitHub('jbhirsh/sift', remote.bare);
      github.state.refusal = `Pull request Pull request is in ${status} status`;
      const { lines } = await run({ app: 'sift', ci, remote, github });
      expect(github.calls.find(([method]) => method === 'PUT')?.[2]).toEqual({
        sha: github.branchHead(),
        merge_method: 'rebase',
      });
      expect(lines.at(-1)).toMatch(/nothing to wait for, so merged \w{7}\.$/);
    },
  );

  it('fails naming the PR and what to do when auto-merge is refused otherwise, saying what it did', async () => {
    const ci = ciRoot();
    const remote = appRemote({ '.github/workflows/hello.yml': 'old\n' });
    const github = fakeGitHub('jbhirsh/sift', remote.bare);
    github.state.refusal = 'Auto merge is not allowed for this repository';
    const failed = await run({ app: 'sift', ci, remote, github }).catch((error) => error);
    expect(failed.message).toBe(
      'GitHub refused to turn auto-merge on for jbhirsh/sift#1 (Auto merge is not allowed for this repository): merge it by hand once its checks pass, or dispatch the sync again.',
    );
    expect(failed.done).toEqual([expect.stringMatching(/^sift: pushed bot\/sync-files/), 'sift: opened #1.']);
  });

  it('says what it pushed when the guard then refuses', async () => {
    const ci = ciRoot();
    const remote = appRemote({ '.github/workflows/hello.yml': 'old\n' });
    const github = fakeGitHub('jbhirsh/sift', remote.bare);
    const api: Api = (method, route, body) => {
      const answer = github.api(method, route, body);
      return route.includes('/compare/') ? { ...(answer as object), ahead_by: 9 } : answer;
    };
    const failed = await run({ app: 'sift', ci, remote, github: { ...github, api } }).catch((e) => e);
    expect(failed.message).toMatch(/the guard refused/);
    expect(failed.done).toEqual([expect.stringMatching(/^sift: pushed bot\/sync-files at \w{7}/)]);
  });

  it('refuses a synced path that is a link in the app, pushing nothing', async () => {
    const ci = ciRoot();
    const remote = appRemote({ '.github/workflows/hello.yml': { mode: '120000', content: 'elsewhere.yml' } });
    const github = fakeGitHub('jbhirsh/BoardGames', remote.bare);
    await expect(run({ app: 'BoardGames', ci, remote, github })).rejects.toThrow(
      '.github/workflows/hello.yml in jbhirsh/BoardGames is not a plain file (mode 120000): the sync writes only plain files, so replace it with one in the app. Nothing was pushed.',
    );
    expect(github.branchHead()).toBe('');
  });

  it('guards a kept PR every run: a push that changes only a mode turns its auto-merge off', async () => {
    const ci = ciRoot();
    const remote = appRemote({ '.github/workflows/hello.yml': 'old\n' });
    const github = fakeGitHub('jbhirsh/sift', remote.bare);
    await run({ app: 'sift', ci, remote, github });
    // Someone pushes the branch with hello.yml made executable: same bytes.
    remote.commit({ '.github/workflows/hello.yml': { mode: '100755' } }, BRANCH);
    const failed = await run({ app: 'sift', ci, remote, github }).catch((e) => e);
    expect(failed.message).toContain('the guard refused');
    expect(failed.message).toContain('.github/workflows/hello.yml has mode 100755, not 100644');
    expect(github.pulls.get(1)?.auto_merge).toBeNull();
  });

  it("refuses to adopt a person's PR from the branch, and ignores one from a fork", async () => {
    const ci = ciRoot();
    const remote = appRemote({ '.github/workflows/hello.yml': 'old\n' });
    const github = fakeGitHub('jbhirsh/sift', remote.bare);
    const base = {
      node_id: 'x',
      draft: false,
      state: 'open',
      mergeable_state: null,
      auto_merge: null,
    };
    github.pulls.set(1, { ...base, number: 1, body: 'from a fork', headRepo: 'someone/sift' });
    const { lines } = await run({ app: 'sift', ci, remote, github });
    expect(lines).toContain('sift: opened #2.');
    github.pulls.set(3, { ...base, number: 3, body: 'my own work' });
    github.pulls.delete(2);
    await expect(run({ app: 'sift', ci, remote, github })).rejects.toThrow(
      "jbhirsh/sift#3 comes from bot/sync-files but the sync didn't open it (its description lacks <!-- sync-files -->): close it, or move its work to another branch, and the next run opens its own.",
    );
  });

  it('deletes a stale branch once nothing differs and no PR is open', async () => {
    const ci = ciRoot();
    const remote = appRemote({ '.github/workflows/hello.yml': 'old\n' });
    const github = fakeGitHub('jbhirsh/BoardGames', remote.bare);
    await run({ app: 'BoardGames', ci, remote, github });
    (github.pulls.get(1) as { state: string }).state = 'closed';
    remote.commit({
      '.github/workflows/hello.yml': HELLO,
      '.github/pull_request_template.md': TEMPLATE,
    });
    expect((await run({ app: 'BoardGames', ci, remote, github })).lines).toEqual([
      'BoardGames: every synced file matches jbhirsh/ci; deleted a stale bot/sync-files.',
    ]);
    expect(github.branchHead()).toBe('');
  });

  it('deletes the branch it pushed when GitHub refuses to open the PR, naming the permission', async () => {
    const ci = ciRoot();
    const remote = appRemote({ '.github/workflows/hello.yml': 'old\n' });
    const github = fakeGitHub('jbhirsh/fog-and-frontier', remote.bare);
    github.state.refuseCreate = true;
    await expect(run({ app: 'fog-and-frontier', ci, remote, github })).rejects.toThrow(
      'GitHub refused to open the sync PR in jbhirsh/fog-and-frontier (HTTP 403: Resource not accessible by personal access token): BOT_PR_TOKEN needs Pull requests read and write there. The pushed bot/sync-files was deleted again.',
    );
    expect(github.branchHead()).toBe('');
  });

  it('refuses a synced file of the app that is not UTF-8 text', async () => {
    const ci = ciRoot();
    const remote = appRemote({ '.github/workflows/hello.yml': Buffer.from([0x6e, 0xff, 0x0a]) });
    const github = fakeGitHub('jbhirsh/BoardGames', remote.bare);
    // prepare reads raw bytes, and refuses them itself.
    const checkout = remote.checkout();
    await expect(
      prepare(
        { APP: 'BoardGames', APP_ROOT: checkout, SYNC_OUT: temp(), CI_SHA },
        { install: () => {}, ciRoot: ci, git },
      ),
    ).rejects.toThrow(
      '.github/workflows/hello.yml in jbhirsh/BoardGames is not UTF-8 text: the sync holds only text files, so replace it in the app.',
    );
    // publish, reading git's text, refuses it the same way.
    const out = temp();
    writeFileSync(
      path.join(out, 'prepared.json'),
      JSON.stringify({ appSha: git(remote.bare)(['rev-parse', 'main']).trim(), settings: {} }),
    );
    expect(() =>
      publish(
        { APP: 'BoardGames', CI_SHA, GH_TOKEN: 't', SYNC_OUT: out },
        {
          api: github.api,
          graphql: github.graphql,
          git: git(temp()),
          remote: remote.url,
          ciRoot: ci,
        },
      ),
    ).toThrow('is not UTF-8 text');
  });

  it('refuses a companion written from a main that has since moved', async () => {
    const ci = ciRoot();
    const remote = appRemote({
      '.github/pull_request_template.md': TEMPLATE,
      '.github/ci.json': SETTINGS,
    });
    const github = fakeGitHub('jbhirsh/BoardGames', remote.bare);
    const checkout = remote.checkout();
    const out = temp();
    await prepare(
      { APP: 'BoardGames', APP_ROOT: checkout, SYNC_OUT: out, CI_SHA },
      { install: () => {}, format: async (text) => text, ciRoot: ci, git },
    );
    remote.commit({ 'other.txt': 'moved\n' });
    expect(() =>
      publish(
        { APP: 'BoardGames', CI_SHA, GH_TOKEN: 't', SYNC_OUT: out },
        {
          api: github.api,
          graphql: github.graphql,
          git: git(temp()),
          remote: remote.url,
          ciRoot: ci,
        },
      ),
    ).toThrow(
      /jbhirsh\/BoardGames's main moved \(\w{7} → \w{7}\) after prepare wrote its \.github\/ci\.json: nothing was pushed/,
    );
    expect(github.branchHead()).toBe('');
  });

  it('names the Prepare job when it left no prepared.json', () => {
    expect(() => readPrepared(path.join(temp(), 'prepared.json'))).toThrow(
      'is missing: the Prepare job for this app failed or was skipped, so its log says why.',
    );
  });
});

describe('planFor, the app’s settings', () => {
  const plan = (text: string | null) =>
    planFor({
      app: 'sift',
      ciRoot: ciRoot(),
      readApp: (file) => (file === '.github/ci.json' && text !== null ? Buffer.from(text) : null),
    });
  const hello = (text: string | null) =>
    plan(text).changes.find((change) => change.path === '.github/workflows/hello.yml');

  it('reads no settings as none, and a blank file as none', () => {
    expect(plan(null).settingsText).toBe('');
    expect(plan('  \n').settingsText).toBe('  \n');
    expect(hello(null)?.companions).toHaveLength(1);
    expect(hello('\n')?.companions).toHaveLength(1);
  });

  it('adds no companion the app’s settings already hold', () => {
    const held = '{"autofix":{"exempt":{"Hello":"mine"}}}';
    expect(plan(held).settingsText).toBe(held);
    expect(hello(held)?.companions).toEqual([]);
  });

  it('refuses settings that are not a JSON object', () => {
    for (const text of ['[]', '[1]', 'null', '1', '"text"', 'true']) {
      expect(() => plan(text), text).toThrow('.github/ci.json must hold an object');
    }
    expect(() => plan('{')).toThrow(SyntaxError);
  });
});

describe('check, against this checkout', () => {
  it('reads the commit this repo’s checkout holds, without its newline', () => {
    const sha = gitIn(CI_ROOT)(['rev-parse', 'HEAD']).trim();
    const api = ((_method: string, route: string) =>
      route.endsWith('commits/main') ? { sha } : { total_count: 1 }) as Api;
    expect(check({ TOKEN_SET: 'true', CI_SHA: sha }, api)).toEqual({
      go: true,
      message: `Syncing from jbhirsh/ci@${sha.slice(0, 7)}, whose CI passed.`,
    });
  });
});

describe('readPrepared, what it refuses', () => {
  const read = (text: string | null) => {
    const file = path.join(temp(), 'prepared.json');
    if (text !== null) writeFileSync(file, text);
    return () => readPrepared(file);
  };

  it('names the Prepare job for a missing file, and anything else for what is not an object', () => {
    expect(read(null)).toThrow('is missing: the Prepare job for this app failed or was skipped');
    for (const text of ['null', '"text"', '5', '{}', JSON.stringify({ appSha: 5, settings: {} })]) {
      expect(read(text), text).toThrow('is not what prepare writes');
    }
    expect(read('{')).toThrow(SyntaxError);
  });

  it('wants settings that map paths to text', () => {
    const sha = 'a'.repeat(40);
    for (const settings of [undefined, null, 'text', [], ['a'], { a: 1 }, { a: 'x', b: null }]) {
      expect(read(JSON.stringify({ appSha: sha, settings })), JSON.stringify(settings)).toThrow(
        'settings must map paths to text',
      );
    }
    expect(read(JSON.stringify({ appSha: sha, settings: {} }))()).toEqual({
      appSha: sha,
      settings: {},
    });
  });
});

describe('prepare, installing Prettier', () => {
  it('installs it when any one change adds a companion, not only when all do', async () => {
    const ci = ciRoot();
    const remote = appRemote({
      '.github/pull_request_template.md': 'an old template\n',
      '.github/ci.json': SETTINGS,
    });
    const github = fakeGitHub('jbhirsh/BoardGames', remote.bare);
    const { installs } = await run({ app: 'BoardGames', ci, remote, github });
    // The template is updated, the workflow added with its companion: two changes, one with keys.
    expect(installs).toHaveLength(1);
  });
});

describe('publish, which PR is the sync’s', () => {
  const base = {
    node_id: 'x',
    draft: false,
    state: 'open',
    mergeable_state: null,
    auto_merge: null,
  };

  it('ignores a PR whose head repository is gone', async () => {
    const ci = ciRoot();
    const remote = appRemote({ '.github/workflows/hello.yml': 'old\n' });
    const github = fakeGitHub('jbhirsh/sift', remote.bare);
    github.pulls.set(1, { ...base, number: 1, body: 'a deleted fork', headRepo: null });
    const { lines } = await run({ app: 'sift', ci, remote, github });
    expect(lines).toContain('sift: opened #2.');
  });

  it('refuses a PR from the branch that has no description', async () => {
    const ci = ciRoot();
    const remote = appRemote({ '.github/workflows/hello.yml': 'old\n' });
    const github = fakeGitHub('jbhirsh/sift', remote.bare);
    github.pulls.set(4, { ...base, number: 4 });
    await expect(run({ app: 'sift', ci, remote, github })).rejects.toThrow(
      "jbhirsh/sift#4 comes from bot/sync-files but the sync didn't open it",
    );
  });
});

describe('publish, when the open PR is not what was meant', () => {
  it('rebuilds a PR whose branch holds only some of the files now to be synced', async () => {
    const ci = ciRoot();
    const remote = appRemote({
      '.github/pull_request_template.md': TEMPLATE,
      '.github/workflows/hello.yml': 'old\n',
    });
    const github = fakeGitHub('jbhirsh/sift', remote.bare);
    await run({ app: 'sift', ci, remote, github });
    const first = github.branchHead();
    // The template now differs too: the branch holds one of the two files to sync.
    remote.commit({ '.github/pull_request_template.md': 'an old template\n' });
    const { lines } = await run({ app: 'sift', ci, remote, github });
    expect(github.branchHead()).not.toBe(first);
    expect(lines[0]).toMatch(/^sift: pushed bot\/sync-files at \w{7}, 2 commit\(s\) on \w{7}\.$/);
  });

  it('rebuilds a PR whose branch holds a file renamed into place', async () => {
    const ci = ciRoot();
    const remote = appRemote({ '.github/workflows/hello.yml': 'old\n' });
    const github = fakeGitHub('jbhirsh/BoardGames', remote.bare);
    await run({ app: 'BoardGames', ci, remote, github });
    const head = github.branchHead();
    const newMain = remote.commit({ 'other.txt': 'unrelated\n' });
    github.state.mergeable = 'clean';
    let altered = false;
    const api: Api = (method, route, body) => {
      const answer = github.api(method, route, body);
      if (altered || route !== `repos/jbhirsh/BoardGames/compare/${newMain}...${head}`) {
        return answer;
      }
      altered = true;
      const c = answer as { files: { status: string }[] };
      return { ...c, files: c.files.map((file) => ({ ...file, status: 'renamed' })) };
    };
    await run({ app: 'BoardGames', ci, remote, github: { ...github, api } });
    expect(altered).toBe(true);
    expect(github.branchHead()).not.toBe(head);
  });
});

describe('guard, in detail', () => {
  const content = Buffer.from('name: x\n');
  const args = {
    repo: 'jbhirsh/sift',
    base: 'base',
    head: 'head',
    commits: 1,
    expected: new Map([['w/a.yml', content]]),
    settingsBefore: '',
    companions: [],
  };
  const file = { filename: 'w/a.yml', status: 'modified', sha: blobSha(content) };
  /** An API whose trees are given by sha: `{ tree: [...] }`. */
  const trees = (byCommit: Record<string, string>, bySha: Record<string, object[]>, compareAnswer: object) =>
    ((_method, route) => {
      if (route.includes('/compare/')) return compareAnswer;
      let m;
      if ((m = /\/git\/commits\/(\w+)$/.exec(route))) return { tree: { sha: byCommit[m[1]] } };
      if ((m = /\/git\/trees\/(\w+)$/.exec(route))) return { tree: bySha[m[1]] };
      throw new Error(`unexpected ${route}`);
    }) as Api;

  it('refuses a branch that is behind its base, however many commits it is ahead', () => {
    const api = trees({ head: 'th', base: 'tb' }, {}, { ahead_by: 1, behind_by: 1, files: [] });
    expect(guard({ ...args, expected: new Map(), api })).toEqual([
      'the branch is 1 commit(s) ahead and 1 behind its base, not 1 and 0',
    ]);
  });

  it('takes a compare that lists no files as one that changes none', () => {
    const none = (() => ({ ahead_by: 0, behind_by: 0 })) as unknown as Api;
    expect(guard({ ...args, commits: 0, expected: new Map(), api: none })).toEqual([]);
  });

  it('takes a modified file that the base does not hold as a plain file there', () => {
    const api = trees(
      { head: 'th', base: 'tb' },
      {
        th: [{ path: 'w', mode: '040000', type: 'tree', sha: 'thw' }],
        thw: [{ path: 'a.yml', mode: '100644', type: 'blob', sha: 'x' }],
        tb: [{ path: 'w', mode: '040000', type: 'tree', sha: 'tbw' }],
        tbw: [],
      },
      { ahead_by: 1, behind_by: 0, files: [file] },
    );
    expect(guard({ ...args, api })).toEqual([]);
    const noDir = trees(
      { head: 'th', base: 'tb' },
      {
        th: [{ path: 'w', mode: '040000', type: 'tree', sha: 'thw' }],
        thw: [{ path: 'a.yml', mode: '100644', type: 'blob', sha: 'x' }],
        tb: [],
      },
      { ahead_by: 1, behind_by: 0, files: [file] },
    );
    expect(guard({ ...args, api: noDir })).toEqual([]);
  });

  it('takes a directory that the base holds as a file as no file there', () => {
    const api = trees(
      { head: 'th', base: 'tb' },
      {
        th: [{ path: 'w', mode: '040000', type: 'tree', sha: 'thw' }],
        thw: [{ path: 'a.yml', mode: '100644', type: 'blob', sha: 'x' }],
        tb: [{ path: 'w', mode: '100644', type: 'blob', sha: 'bw' }],
      },
      { ahead_by: 1, behind_by: 0, files: [file] },
    );
    expect(guard({ ...args, api })).toEqual([]);
  });
});

describe('gitIn, its environment', () => {
  it('passes the rest of the environment on, and drops only the GIT_* variables', () => {
    const home = temp();
    writeFileSync(path.join(home, '.gitconfig'), '[user]\n\tname = From Home\n');
    const saved = { HOME: process.env.HOME, XDG: process.env.XDG_CONFIG_HOME };
    process.env.HOME = home;
    process.env.XDG_CONFIG_HOME = path.join(home, 'xdg');
    try {
      expect(gitIn(temp())(['config', '--global', 'user.name']).trim()).toBe('From Home');
    } finally {
      process.env.HOME = saved.HOME;
      if (saved.XDG === undefined) delete process.env.XDG_CONFIG_HOME;
      else process.env.XDG_CONFIG_HOME = saved.XDG;
    }
  });
});

describe('publish, what it hands git and GitHub', () => {
  type Call = { args: string[]; env?: Record<string, string> };

  it('gives the token to the commands that reach GitHub, and to no other', async () => {
    const ci = ciRoot();
    const remote = appRemote({ '.github/workflows/hello.yml': 'old\n' });
    const github = fakeGitHub('jbhirsh/BoardGames', remote.bare);
    const calls: Call[] = [];
    const wrapGit =
      (g: Git): Git =>
      (args, options) => {
        calls.push({ args, env: options?.env });
        return g(args, options);
      };
    await run({ app: 'BoardGames', ci, remote, github, wrapGit });
    const token = {
      GIT_CONFIG_COUNT: '1',
      GIT_CONFIG_KEY_0: 'http.https://github.com/.extraheader',
      GIT_CONFIG_VALUE_0: `AUTHORIZATION: basic ${Buffer.from('x-access-token:secret').toString('base64')}`,
    };
    const reaching = calls.filter((c) => c.args.includes('push') || c.args[0] === 'ls-remote');
    expect(reaching.length).toBeGreaterThanOrEqual(2);
    for (const call of reaching) expect(call.env, call.args.join(' ')).toEqual(token);
    for (const call of calls.filter((c) => !reaching.includes(c))) {
      expect(call.env?.GIT_CONFIG_COUNT, call.args.join(' ')).toBeUndefined();
    }
  });

  it('gives the token to the push that takes the branch down when GitHub refuses the PR', async () => {
    const ci = ciRoot();
    const remote = appRemote({ '.github/workflows/hello.yml': 'old\n' });
    const github = fakeGitHub('jbhirsh/fog-and-frontier', remote.bare);
    github.state.refuseCreate = true;
    const calls: Call[] = [];
    const wrapGit =
      (g: Git): Git =>
      (args, options) => {
        calls.push({ args, env: options?.env });
        return g(args, options);
      };
    await expect(run({ app: 'fog-and-frontier', ci, remote, github, wrapGit })).rejects.toThrow();
    const unpush = calls.filter((c) => c.args.at(-1) === `:refs/heads/${BRANCH}`);
    expect(unpush).toHaveLength(1);
    expect(unpush[0].env?.GIT_CONFIG_VALUE_0).toMatch(/^AUTHORIZATION: basic /);
  });

  it('asks for the PR’s review threads by owner, name and number', async () => {
    const ci = ciRoot();
    const remote = appRemote({ '.github/workflows/hello.yml': 'old\n' });
    const github = fakeGitHub('jbhirsh/BoardGames', remote.bare);
    const asked: Record<string, unknown>[] = [];
    const graphql: Graphql = (query, variables) => {
      if (query.includes('reviewThreads')) asked.push(variables);
      return github.graphql(query, variables);
    };
    await run({ app: 'BoardGames', ci, remote, github: { ...github, graphql } });
    expect(asked).toEqual([{ owner: 'jbhirsh', name: 'BoardGames', number: 1 }]);
  });

  it('opens the PR with its title, branch, base and description', async () => {
    const ci = ciRoot();
    const remote = appRemote({ '.github/workflows/hello.yml': 'old\n' });
    const github = fakeGitHub('jbhirsh/BoardGames', remote.bare);
    await run({ app: 'BoardGames', ci, remote, github });
    const opened = github.calls.find(([method, route]) => method === 'POST' && route.endsWith('/pulls'));
    expect(opened?.[2]).toMatchObject({
      title: 'Sync shared files with jbhirsh/ci',
      head: 'bot/sync-files',
      base: 'main',
    });
    // A rewrite sends the title and the description, and nothing else.
    writeFileSync(path.join(ci, 'sync/callers/hello.yml'), `${HELLO}# newer\n`);
    await run({ app: 'BoardGames', ci, remote, github });
    const patch = github.calls.filter(([method, route]) => method === 'PATCH' && route.endsWith('/pulls/1'));
    expect(Object.keys(patch.at(-1)?.[2] as object).sort()).toEqual(['body', 'title']);
  });
});

describe('publish, the threads and rules it reads', () => {
  it.each([
    ['nothing', null],
    ['an empty answer', {}],
    ['no pull request', { repository: {} }],
    ['no threads', { repository: { pullRequest: {} } }],
    ['no nodes', { repository: { pullRequest: { reviewThreads: {} } } }],
  ])('finds no review thread in %s', async (_name, answer) => {
    const ci = ciRoot();
    const remote = appRemote({ '.github/workflows/hello.yml': 'old\n' });
    const github = fakeGitHub('jbhirsh/sift', remote.bare);
    const graphql: Graphql = (query, variables) =>
      query.includes('reviewThreads') ? answer : github.graphql(query, variables);
    expect((await run({ app: 'sift', ci, remote, github: { ...github, graphql } })).lines).toContain(
      'sift: opened #1.',
    );
  });

  it('names a thread whose first comment is missing, with no link', async () => {
    const ci = ciRoot();
    const remote = appRemote({ '.github/workflows/hello.yml': 'old\n' });
    const github = fakeGitHub('jbhirsh/sift', remote.bare);
    for (const comments of [undefined, {}, { nodes: [] }]) {
      github.state.threads = [{ isResolved: false, path: 'a.yml', line: 3, comments }];
      const failed = await run({ app: 'sift', ci, remote, github }).catch((error) => error);
      expect(failed.message).toBe('sift: bot/sync-files is blocked: unresolved review thread on a.yml:3');
      github.pulls.clear();
      git(remote.bare)(['update-ref', '-d', `refs/heads/${BRANCH}`]);
    }
  });

  it('reads the required checks from the rules of that type alone, and from those with settings', async () => {
    const ci = ciRoot();
    const remote = appRemote({ '.github/workflows/hello.yml': 'old\n' });
    const github = fakeGitHub('jbhirsh/sift', remote.bare);
    await run({ app: 'sift', ci, remote, github });
    github.state.checkRuns = [{ id: 1, name: 'X', status: 'completed', conclusion: 'failure' }];
    const rules =
      (list: object[]): Api =>
      (method, route, body) =>
        route.startsWith('repos/jbhirsh/sift/rules/branches/main') ? list : github.api(method, route, body);
    // A rule of another type that names X is not a required check.
    const other = rules([
      { type: 'required_status_checks', parameters: { required_status_checks: [] } },
      { type: 'merge_queue', parameters: { required_status_checks: [{ context: 'X' }] } },
    ]);
    expect((await run({ app: 'sift', ci, remote, github: { ...github, api: other } })).lines).toEqual([
      'sift: #1 already holds these files; left as it is.',
    ]);
    // A required-checks rule with no settings names none.
    const bare = rules([{ type: 'required_status_checks' }]);
    expect((await run({ app: 'sift', ci, remote, github: { ...github, api: bare } })).lines).toEqual([
      'sift: #1 already holds these files; left as it is.',
    ]);
    // And one that names X makes the failed run a cause.
    const named = rules([
      {
        type: 'required_status_checks',
        parameters: { required_status_checks: [{ context: 'X' }] },
      },
    ]);
    await expect(run({ app: 'sift', ci, remote, github: { ...github, api: named } })).rejects.toThrow(
      'sift: bot/sync-files is blocked: required check "X" failed',
    );
  });
});

describe('publish, the errors it raises', () => {
  const failing =
    (stderr: string, message = 'git push failed') =>
    (g: Git) =>
      ((args, options) => {
        if (args.includes('push')) throw Object.assign(new Error(message), { stderr });
        return g(args, options);
      }) as Git;

  it('keeps the error git raised as the cause of a refusal it names', async () => {
    const ci = ciRoot();
    const remote = appRemote({});
    const github = fakeGitHub('jbhirsh/fog-and-frontier', remote.bare);
    for (const stderr of [
      'refusing to allow a Personal Access Token to create or update workflow `x.yml` without `workflow` scope',
      'remote: Permission to jbhirsh/x.git denied to y.',
    ]) {
      const failed = await run({
        app: 'fog-and-frontier',
        ci,
        remote,
        github,
        wrapGit: failing(stderr),
      }).catch((error) => error);
      expect(failed.cause).toBeInstanceOf(Error);
      expect(failed.cause.message).toBe('git push failed');
    }
  });

  it('passes on what is thrown when it is not an error at all', async () => {
    const ci = ciRoot();
    const remote = appRemote({});
    const github = fakeGitHub('jbhirsh/sift', remote.bare);
    const wrapGit = (g: Git) =>
      ((args, options) => {
        if (args.includes('push')) throw null;
        return g(args, options);
      }) as Git;
    const failed = await run({ app: 'sift', ci, remote, github, wrapGit }).then(
      () => 'no',
      (error) => error,
    );
    expect(failed).toBeNull();
  });

  it('keeps the error of a refused auto-merge as its cause, and names its first line trimmed', async () => {
    const ci = ciRoot();
    const remote = appRemote({ '.github/workflows/hello.yml': 'old\n' });
    const github = fakeGitHub('jbhirsh/sift', remote.bare);
    const refused = Object.assign(new Error(''), { stderr: 'Auto merge is not allowed\nmore' });
    const graphql: Graphql = (query, variables) => {
      if (query.includes('enablePullRequestAutoMerge')) throw refused;
      return github.graphql(query, variables);
    };
    const failed = await run({ app: 'sift', ci, remote, github: { ...github, graphql } }).catch((error) => error);
    expect(failed.message).toContain('jbhirsh/sift#1 (Auto merge is not allowed)');
    expect(failed.cause).toBe(refused);
  });

  it.each([
    ['the first line gh printed, past a blank one', 'Command failed', '\n gh: Refused\n'],
    ['the message, past a blank line, when gh printed nothing', '\n gh: Refused', ''],
  ])('gives as the reason %s', async (_, message, stderr) => {
    const ci = ciRoot();
    const remote = appRemote({ '.github/workflows/hello.yml': 'old\n' });
    const github = fakeGitHub('jbhirsh/sift', remote.bare);
    const graphql: Graphql = (query, variables) => {
      if (query.includes('enablePullRequestAutoMerge')) throw Object.assign(new Error(message), { stderr });
      return github.graphql(query, variables);
    };
    await expect(run({ app: 'sift', ci, remote, github: { ...github, graphql } })).rejects.toThrow('(gh: Refused)');
  });

  it('keeps the error of a refused PR as its cause, and names its first line trimmed', async () => {
    const ci = ciRoot();
    const remote = appRemote({ '.github/workflows/hello.yml': 'old\n' });
    const github = fakeGitHub('jbhirsh/sift', remote.bare);
    const refused = Object.assign(new Error(''), { stderr: 'Resource not accessible\nmore' });
    const api: Api = (method, route, body) => {
      if (method === 'POST' && route.endsWith('/pulls')) throw refused;
      return github.api(method, route, body);
    };
    const failed = await run({ app: 'sift', ci, remote, github: { ...github, api } }).catch((error) => error);
    expect(failed.message).toContain('to open the sync PR in jbhirsh/sift (Resource not accessible)');
    expect(failed.cause).toBe(refused);
  });
});

describe('main, from the command line', () => {
  it('writes the go flag to GITHUB_OUTPUT when it is given, and prints the message', async () => {
    const out = path.join(temp(), 'out');
    const lines: string[] = [];
    const api = ((_method: string, route: string) =>
      route.endsWith('commits/main') ? { sha: CI_SHA } : { total_count: 1 }) as Api;
    const code = await main(['check'], { TOKEN_SET: 'true', CI_SHA, GITHUB_OUTPUT: out }, (line) => lines.push(line), {
      api,
      checkedOut: () => CI_SHA,
    });
    expect(code).toBe(0);
    expect(readFileSync(out, 'utf8')).toBe('go=true\n');
    expect(lines).toEqual(['Syncing from jbhirsh/ci@abcdef0, whose CI passed.']);
    // Appended, never over what a step wrote before.
    writeFileSync(out, 'earlier=1\n');
    await main(['check'], { TOKEN_SET: 'true', CI_SHA, GITHUB_OUTPUT: out }, () => {}, {
      api,
      checkedOut: () => CI_SHA,
    });
    expect(readFileSync(out, 'utf8')).toBe('earlier=1\ngo=true\n');
    // And nothing to write to when it is not given.
    expect(
      await main(['check'], { TOKEN_SET: 'true', CI_SHA }, () => {}, {
        api,
        checkedOut: () => CI_SHA,
      }),
    ).toBe(0);
  });

  it('prints the usage for any other command, and for a dry run without its two arguments', async () => {
    const usage = 'usage: node sync/sync.ts check | prepare | publish | dry-run <app> <app dir>';
    for (const argv of [
      [],
      ['nope'],
      ['nope', 'sift', 'a'],
      ['dry-run'],
      ['dry-run', 'sift'],
      ['dry-run', 'sift', 'a', 'b'],
    ]) {
      const lines: string[] = [];
      expect(await main(argv, {}, (line) => lines.push(line)), argv.join(' ')).toBe(2);
      expect(lines).toEqual([usage]);
    }
  });
});

describe('publish, more of what it does', () => {
  it('syncs when main moves after prepare, if no file adds a companion', async () => {
    const ci = ciRoot();
    const remote = appRemote({ '.github/workflows/hello.yml': 'old\n' });
    const github = fakeGitHub('jbhirsh/BoardGames', remote.bare);
    const { lines } = await run({
      app: 'BoardGames',
      ci,
      remote,
      github,
      between: () => {
        remote.commit({ 'other.txt': 'main moved\n' });
      },
    });
    expect(lines).toContain('BoardGames: opened #1.');
  });

  it('says in its comment which commit of this repo the PR now matches', async () => {
    const ci = ciRoot();
    const remote = appRemote({ '.github/workflows/hello.yml': 'old\n' });
    const github = fakeGitHub('jbhirsh/BoardGames', remote.bare);
    await run({ app: 'BoardGames', ci, remote, github });
    remote.commit({
      '.github/workflows/hello.yml': HELLO,
      '.github/pull_request_template.md': TEMPLATE,
    });
    await run({ app: 'BoardGames', ci, remote, github });
    const comment = github.calls.find(([method, route]) => method === 'POST' && route.endsWith('/comments'));
    expect(comment?.[2]).toEqual({
      body: `Every synced file in this repo matches [jbhirsh/ci@${CI_SHA.slice(0, 7)}](https://github.com/jbhirsh/ci/commit/${CI_SHA}) again, so this PR has nothing left to sync.`,
    });
  });

  it('turns auto-merge off once, not again, when it rebuilds a PR and the guard then refuses', async () => {
    const ci = ciRoot();
    const remote = appRemote({ '.github/workflows/hello.yml': 'old\n' });
    const github = fakeGitHub('jbhirsh/BoardGames', remote.bare);
    await run({ app: 'BoardGames', ci, remote, github });
    writeFileSync(path.join(ci, 'sync/callers/hello.yml'), `${HELLO}# newer\n`);
    const api: Api = (method, route, body) => {
      const answer = github.api(method, route, body);
      if (!route.includes('/compare/')) return answer;
      const c = answer as { files: unknown[] };
      return {
        ...c,
        files: [...c.files, { filename: 'package.json', status: 'modified', sha: 'x' }],
      };
    };
    await expect(run({ app: 'BoardGames', ci, remote, github: { ...github, api } })).rejects.toThrow(
      'the guard refused',
    );
    const offs = github.mutations.filter((m) => m.query.includes('disablePullRequestAutoMerge'));
    expect(offs).toHaveLength(1);
  });

  it('leaves auto-merge alone when it keeps a PR the guard refuses and none was on', async () => {
    const ci = ciRoot();
    const remote = appRemote({ '.github/workflows/hello.yml': 'old\n' });
    const github = fakeGitHub('jbhirsh/sift', remote.bare);
    await run({ app: 'sift', ci, remote, github });
    (github.pulls.get(1) as { auto_merge: unknown }).auto_merge = null;
    const before = github.mutations.length;
    const api: Api = (method, route, body) => {
      const answer = github.api(method, route, body);
      return route.includes('/compare/') ? { ...(answer as object), ahead_by: 9 } : answer;
    };
    await expect(run({ app: 'sift', ci, remote, github: { ...github, api } })).rejects.toThrow('the guard refused');
    expect(github.mutations).toHaveLength(before);
  });

  it('reads the app’s settings at the branch’s base when it keeps a PR that added a companion', async () => {
    const ci = ciRoot();
    const remote = appRemote({
      '.github/pull_request_template.md': TEMPLATE,
      '.github/ci.json': SETTINGS,
    });
    const github = fakeGitHub('jbhirsh/BoardGames', remote.bare);
    await run({ app: 'BoardGames', ci, remote, github });
    const head = github.branchHead();
    remote.commit({ 'other.txt': 'unrelated\n' });
    github.state.mergeable = 'clean';
    const { lines } = await run({ app: 'BoardGames', ci, remote, github });
    expect(github.branchHead()).toBe(head);
    expect(lines).toEqual(['BoardGames: #1 already holds these files; left as it is.']);
  });

  it('fails on any error of the settings read but a missing file', async () => {
    const ci = ciRoot();
    const remote = appRemote({ '.github/workflows/hello.yml': 'old\n' });
    const github = fakeGitHub('jbhirsh/sift', remote.bare);
    await run({ app: 'sift', ci, remote, github });
    remote.commit({ 'other.txt': 'unrelated\n' });
    github.state.mergeable = 'clean';
    const api: Api = (method, route, body) => {
      if (route.includes('/contents/')) throw Object.assign(new Error('HTTP 500'), { status: 500 });
      return github.api(method, route, body);
    };
    await expect(run({ app: 'sift', ci, remote, github: { ...github, api } })).rejects.toThrow('HTTP 500');
  });

  it('deletes a branch that is already gone without failing, and fails on any other refusal', async () => {
    const ci = ciRoot();
    const remote = appRemote({ '.github/workflows/hello.yml': 'old\n' });
    const github = fakeGitHub('jbhirsh/BoardGames', remote.bare);
    await run({ app: 'BoardGames', ci, remote, github });
    (github.pulls.get(1) as { state: string }).state = 'closed';
    remote.commit({
      '.github/workflows/hello.yml': HELLO,
      '.github/pull_request_template.md': TEMPLATE,
    });
    const refusing =
      (error: unknown): Api =>
      (method, route, body) => {
        if (method === 'DELETE') throw error;
        return github.api(method, route, body);
      };
    for (const status of [404, 422]) {
      const api = refusing(Object.assign(new Error(`HTTP ${status}`), { status }));
      expect((await run({ app: 'BoardGames', ci, remote, github: { ...github, api } })).lines).toEqual([
        'BoardGames: every synced file matches jbhirsh/ci; deleted a stale bot/sync-files.',
      ]);
    }
    for (const error of [Object.assign(new Error('HTTP 500'), { status: 500 }), new Error('offline')]) {
      await expect(run({ app: 'BoardGames', ci, remote, github: { ...github, api: refusing(error) } })).rejects.toThrow(
        error.message,
      );
    }
  });
});

describe('dryRun, the commit it names', () => {
  it('names this repo’s HEAD, and HEAD when it is no repository', () => {
    const app = temp();
    writeFiles(app, { '.github/workflows/hello.yml': 'old\n' });
    const sha = gitIn(CI_ROOT)(['rev-parse', 'HEAD']).trim();
    const real = dryRun('BoardGames', app, CI_ROOT);
    expect(real.at(-1)).toContain(`/commit/${sha})`);
    const none = dryRun('BoardGames', app, ciRoot());
    expect(none.at(-1)).toContain('/commit/HEAD)');
  });
});

describe('main, each command', () => {
  /** The app's checkout, its remote and a fake GitHub, and the env of its steps. */
  function setup(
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

  it('prints what prepare and the dry run would do, line by line', async () => {
    const { env, deps, checkout } = setup();
    const lines: string[] = [];
    expect(await main(['prepare'], env, (l) => lines.push(l), { ...deps, install: () => {} })).toBe(0);
    expect(lines[0]).toBe(
      'BoardGames: would open or update one PR from bot/sync-files, "Sync shared files with jbhirsh/ci", with 2 commit(s):',
    );
    expect(lines).toHaveLength(3);
    const dry: string[] = [];
    expect(await main(['dry-run', 'BoardGames', checkout], {}, (l) => dry.push(l), deps)).toBe(0);
    expect(dry.slice(0, 3)).toEqual(lines);
    expect(dry.at(-1)).toContain('## Checklist');
  });

  it('works in RUNNER_TEMP when it is set, else in SYNC_OUT, creating the folder', async () => {
    for (const runner of [true, false]) {
      const { env, deps } = setup();
      const parent = temp();
      const full = { ...env, ...(runner ? { RUNNER_TEMP: path.join(parent, 'a', 'b') } : {}) };
      await main(['prepare'], full, () => {}, { ...deps, install: () => {} });
      const where: string[] = [];
      const lines: string[] = [];
      const code = await main(['publish'], full, (l) => lines.push(l), {
        ...deps,
        gitFor: (cwd) => {
          where.push(cwd);
          return git(cwd);
        },
      });
      expect(code, lines.join('\n')).toBe(0);
      const root = runner ? path.join(parent, 'a', 'b') : env.SYNC_OUT;
      expect(where).toEqual([path.join(root, 'sync-files-git')]);
    }
  });

  it('prints any thrown value as an error, and what the run had done before', async () => {
    const lines: string[] = [];
    const api = (() => {
      throw null;
    }) as unknown as Api;
    expect(await main(['check'], { TOKEN_SET: 'true', CI_SHA }, (l) => lines.push(l), { api })).toBe(1);
    expect(lines).toEqual(['::error::null']);
  });

  it('installs the app’s packages with npm ci, ignoring scripts, in its folder', async () => {
    const { env, deps, checkout } = setup(
      {},
      { '.github/pull_request_template.md': TEMPLATE, '.github/ci.json': SETTINGS },
    );
    // An app with a file that adds a companion needs Prettier, which the app's own install brings.
    mkdirSync(path.join(checkout, 'node_modules'));
    symlinkSync(path.join(CI_ROOT, 'node_modules/prettier'), path.join(checkout, 'node_modules/prettier'));
    const shims = temp();
    const log = path.join(shims, 'log.json');
    writeFileSync(
      path.join(shims, 'npm'),
      `#!/usr/bin/env node\nrequire('fs').writeFileSync(${JSON.stringify(log)}, JSON.stringify({ args: process.argv.slice(2), cwd: process.cwd() }));\n`,
      { mode: 0o755 },
    );
    const saved = process.env.PATH;
    process.env.PATH = `${shims}:${saved}`;
    try {
      expect(await main(['prepare'], env, () => {}, deps)).toBe(0);
    } finally {
      process.env.PATH = saved;
    }
    expect(JSON.parse(readFileSync(log, 'utf8'))).toEqual({
      args: ['ci', '--ignore-scripts', '--no-audit', '--no-fund'],
      cwd: realpathSync(checkout),
    });
  });
});

describe('ghGraphql', () => {
  /** A `gh` that logs its arguments and input and answers with `out`. */
  function withGh(out: string, run: () => unknown) {
    const dir = temp();
    const log = path.join(dir, 'log.json');
    writeFileSync(path.join(dir, 'out.json'), out);
    writeFileSync(
      path.join(dir, 'gh'),
      `#!/usr/bin/env node\nconst fs = require('fs');\nfs.writeFileSync(${JSON.stringify(log)}, JSON.stringify({ args: process.argv.slice(2), input: fs.readFileSync(0, 'utf8') }));\nprocess.stdout.write(fs.readFileSync(${JSON.stringify(path.join(dir, 'out.json'))}, 'utf8'));\n`,
      { mode: 0o755 },
    );
    const saved = process.env.PATH;
    process.env.PATH = `${dir}:${saved}`;
    try {
      return {
        result: run(),
        seen: JSON.parse(readFileSync(log, 'utf8')) as { args: string[]; input: string },
      };
    } finally {
      process.env.PATH = saved;
    }
  }

  it('sends the query and variables through gh api graphql, and returns the data', () => {
    const { result, seen } = withGh('{"data":{"x":1}}', () => ghGraphql('query { x }', { a: 1 }));
    expect(result).toEqual({ x: 1 });
    expect(seen.args).toEqual(['api', 'graphql', '--input', '-']);
    expect(JSON.parse(seen.input)).toEqual({ query: 'query { x }', variables: { a: 1 } });
  });

  it('returns the data of an answer with no errors, or an empty list of them', () => {
    expect(withGh('{"data":{"x":2},"errors":[]}', () => ghGraphql('q', {})).result).toEqual({
      x: 2,
    });
    expect(withGh('{}', () => ghGraphql('q', {})).result).toBeUndefined();
  });

  it('throws the errors it is given, each message', () => {
    expect(() => withGh('{"errors":[{"message":"first"},{"message":"second"}]}', () => ghGraphql('q', {}))).toThrow(
      'first; second',
    );
  });
});

describe('sync.ts as a command', () => {
  const script = fileURLToPath(new URL('./sync.ts', import.meta.url));

  it('runs its command from the arguments after the script, and sets the exit code', async () => {
    expect(await runAsScript(script, ['check'], {})).toBe(1);
    expect(await runAsScript(script, [], {})).toBe(2);
  });

  it('runs nothing when it is only imported', async () => {
    expect(await importOnly(script)).toBeUndefined();
  });
});

/**
 * `publish`'s git, for a temporary `file://` remote. Claude's cloud sessions set
 * `GIT_PROTOCOL_FROM_USER=0` on reads, so a blobless clone's fetch there needs `file` allowed.
 */
function publishGit(cwd: string): Git {
  const run = gitIn(cwd);
  return (args, options) => run(['-c', 'protocol.file.allow=always', ...args], options);
}

/**
 * The app as a real bare repository holding these files. Its folders are not `temp()`'s: the
 * syncs on it run once, before the tests that read them.
 */
function realRemote(dir: string, files: Record<string, string>) {
  const make = () => mkdtempSync(path.join(dir, 'repo-'));
  const bare = make();
  gitIn(bare)(['init', '-q', '--bare', '-b', 'main']);
  gitIn(bare)(['config', 'uploadpack.allowFilter', 'true']);
  gitIn(bare)(['config', 'uploadpack.allowAnySHA1InWant', 'true']);
  const url = `file://${bare}`;
  const work = make();
  gitIn(work)(['init', '-q', '-b', 'main']);
  const commit = (more: Record<string, string>) => {
    writeFiles(work, more);
    // `-f`: these files are meant to be committed despite the developer's global ignore rules.
    gitIn(work)(['add', '-f', '--', ...Object.keys(more)]);
    gitIn(work)(['commit', '-q', '--no-gpg-sign', '-m', 'app'], { env: PERSON });
    gitIn(work)(['push', '-q', url, 'main']);
    return '';
  };
  const checkout = () => {
    const to = make();
    execFileSync('git', ['clone', '-q', url, to], { env: { PATH: process.env.PATH } });
    return to;
  };
  commit({ 'README.md': 'app\n', ...files });
  return { bare, url, commit, checkout, git: gitIn, gitFor: publishGit } as unknown as Remote;
}

/** Whether a repository holds the object. */
const holds = (cwd: string, sha: string) =>
  gitIn(cwd)(['cat-file', '--batch-all-objects', '--batch-check=%(objectname)']).includes(sha);

describe('publish, on real git', () => {
  let dir = '';
  beforeAll(() => {
    dir = mkdtempSync(path.join(tmpdir(), 'sync-real-'));
  });
  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  /** A first sync into an app with a big file of its own. */
  async function synced(wrap: (remote: Remote) => (git: Git) => Git) {
    const remote = realRemote(dir, { 'docs/big.bin': 'x'.repeat(100_000), '.github/workflows/hello.yml': 'old\n' });
    const big = gitIn(remote.bare)(['rev-parse', 'main:docs/big.bin']).trim();
    const github = fakeGitHub('jbhirsh/BoardGames', remote.bare, gitIn);
    const done = await run({ app: 'BoardGames', ci: ciRoot(), remote, github, wrapGit: wrap(remote) });
    // Read here: a run's folders are removed after the next test.
    return { remote, github, fetchedBig: holds(done.work, big), ...done };
  }

  describe('as the action runs it', () => {
    let first: Awaited<ReturnType<typeof synced>>;
    beforeAll(async () => {
      first = await synced(() => (g) => g);
    });

    it('pushes a commit per file, byte-identical, and opens the PR', () => {
      const { remote, github, lines } = first;
      expect(lines).toContain('BoardGames: opened #1.');
      expect(gitIn(remote.bare)(['show', `refs/heads/${BRANCH}:.github/workflows/hello.yml`])).toBe(HELLO);
      expect(github.mutations).toHaveLength(1);
    });

    it("fetches no blob of the app's beyond the files it reads", () => {
      expect(first.fetchedBig).toBe(false);
    });
  });

  describe('when main moves before the push, with negotiation off', () => {
    let moved: Awaited<ReturnType<typeof synced>>;
    beforeAll(async () => {
      moved = await synced((remote) => (g) => (args, options) => {
        // main moves after the sync read it, so GitHub no longer advertises its base.
        if (args[0] === 'ls-remote' && args.includes(`refs/heads/${BRANCH}`)) {
          remote.commit({ 'moved.txt': 'main moved\n' });
        }
        // As git's own default, which this sandbox's global config changes.
        return g(args.includes('push') ? ['-c', 'push.negotiate=false', ...args] : args, options);
      });
    });

    it('still fetches no blob of the app', () => {
      expect(moved.github.branchHead()).not.toBe('');
      expect(moved.fetchedBig).toBe(false);
    });
  });
});

describe('a retired file, at each step', () => {
  const retiredRoot = (apps: string[]) => {
    const ci = ciRoot();
    const manifest = path.join(ci, 'sync/manifest.json');
    const held = JSON.parse(readFileSync(manifest, 'utf8'));
    held.retired = [{ path: 'old.yml', apps, why: 'gone' }];
    writeFileSync(manifest, JSON.stringify(held));
    return ci;
  };

  it('is deleted only in the apps it lists', () => {
    const paths = (apps: string[]) =>
      planFor({
        app: 'sift',
        ciRoot: retiredRoot(apps),
        readApp: (file) => (file === 'old.yml' ? Buffer.from('name: Old\n') : null),
      })
        .changes.filter((change) => change.status === 'removed')
        .map((change) => change.path);
    expect(paths(['sift'])).toEqual(['old.yml']);
    expect(paths(['BoardGames'])).toEqual([]);
  });

  it('passes the guard only when the branch removes it', () => {
    const problems = (status: string) =>
      guard({
        api: (() => ({ ahead_by: 1, behind_by: 0, files: [{ filename: 'old.yml', status, sha: null }] })) as Api,
        repo: 'jbhirsh/sift',
        base: 'base',
        head: 'head',
        commits: 1,
        expected: new Map([['old.yml', null]]),
        settingsBefore: '',
        companions: [],
      });
    expect(problems('removed')).toEqual([]);
    expect(problems('modified')).toEqual(['old.yml is modified, not removed']);
  });
});

describe('prepare, on a checkout', () => {
  it('reports with no CI_SHA given', async () => {
    const root = appRemote({ '.github/pull_request_template.md': 'old\n' }).checkout();
    const env = { APP: 'sift', APP_ROOT: root, SYNC_OUT: temp() };
    const deps = { install: () => {}, format: async (text: string) => text, ciRoot: ciRoot(), git };
    const lines = await prepare(env, deps);
    expect(lines.join('\n')).toContain('Sync .github/pull_request_template.md with jbhirsh/ci');
  });

  it('refuses a synced file that is not text, naming it', async () => {
    const root = appRemote({ '.github/pull_request_template.md': Buffer.from([0xff, 0xfe]) }).checkout();
    const env = { APP: 'sift', APP_ROOT: root, SYNC_OUT: temp() };
    await expect(prepare(env, { install: () => {}, ciRoot: ciRoot(), git })).rejects.toThrow('is not UTF-8 text');
  });
});
