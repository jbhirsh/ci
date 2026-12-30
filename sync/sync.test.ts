// The sync against a git remote and a fake GitHub API. A repository stands in for the app on
// GitHub. PRs, compares and trees are read from it, so the guard checks what was pushed.
//
// The repositories are in memory (test-git.ts), which test-git.integration.test.ts holds to real git.
// sync.integration.test.ts runs a few syncs on real git.

import { readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { CI_ROOT, loadManifest, resolve } from './manifest.ts';
import { BRANCH, blobSha } from './plan.ts';
import { check, main } from './sync.ts';
import { publish } from './publish.ts';
import { appOf, contentProblems, prepare, readPrepared } from './prepare.ts';
import { guard } from './github.ts';
import { SECRET } from './git.ts';
import type { Git } from './git.ts';
import type { Api } from '../lib/comment.ts';
import type { Graphql } from './merge.ts';
import {
  CI_SHA,
  HELLO,
  SETTINGS,
  SIFT_HELLO,
  TEMPLATE,
  appRemote,
  ciRoot,
  fakeGitHub,
  git,
  run,
  temp,
  temps,
  world,
  withExtraFile,
} from './test-sync.ts';
import type { Failure } from './test-sync.ts';
import type { Json } from '../lib/test-json.ts';

afterEach(() => {
  for (const dir of temps.splice(0)) rmSync(dir, { recursive: true, force: true });
});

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
    expect(JSON.parse(onBranch(remote.bare, '.github/ci.json')) as Json).toEqual({
      autofix: { exempt: { 'PR changes': 'data', Hello: 'says hello' } },
    });
    expect(github.pulls.get(1)?.body).toContain('`.github/ci.json` gains `autofix.exempt.Hello`');
  });

  it('deletes a retired file in a commit of its own', async () => {
    const ci = ciRoot();
    const manifest = path.join(ci, 'sync/manifest.json');
    const held = JSON.parse(readFileSync(manifest, 'utf8')) as { retired?: unknown };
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
    const failed = (await run({ app: 'sift', ci, remote, github }).catch(
      (error: unknown) => error as Failure,
    )) as Failure;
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
    const failed = (await run({ app: 'sift', ci, remote, github }).catch(
      (error: unknown) => error as Failure,
    )) as Failure;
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
    const api = withExtraFile(github.api);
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

describe('main', () => {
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
