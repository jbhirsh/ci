// publish in the cases review found, and the command line around it.
import { readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { runAsScript } from '../lib/test-script.ts';
import { BRANCH, blobSha } from './plan.ts';
import { main } from './sync.ts';
import { publish } from './publish.ts';
import { planFor, prepare, readPrepared } from './prepare.ts';
import { guard } from './github.ts';
import type { Git } from './git.ts';
import type { Api } from '../lib/comment.ts';
import type { Graphql } from './merge.ts';
import {
  CI_SHA,
  HELLO,
  SETTINGS,
  TEMPLATE,
  appRemote,
  ciRoot,
  fakeGitHub,
  git,
  run,
  temp,
  temps,
  setup,
  withExtraFile,
} from './test-sync.ts';
import type { Failure } from './test-sync.ts';

afterEach(() => {
  for (const dir of temps.splice(0)) rmSync(dir, { recursive: true, force: true });
});

type Call = { args: string[]; env?: Record<string, string> };

/** `git`, with each call noted in `calls`. */
const recording =
  (calls: Call[]) =>
  (g: Git): Git =>
  (args, options) => {
    calls.push({ args, env: options?.env });
    return g(args, options);
  };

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
    const failed = (await run({ app: 'sift', ci, remote, github }).catch(
      (error: unknown) => error as Failure,
    )) as Failure;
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
    const failed = (await run({ app: 'sift', ci, remote, github: { ...github, api } }).catch(
      (e: unknown) => e as Failure,
    )) as Failure;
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
    const failed = (await run({ app: 'sift', ci, remote, github }).catch((e: unknown) => e as Failure)) as Failure;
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
      { install: () => {}, format: (text) => Promise.resolve(text), ciRoot: ci, git },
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

  it('wants a full commit SHA and nothing round it', () => {
    const sha = 'a'.repeat(40);
    for (const appSha of ['a', `x${sha}`, `${sha}a`, 'x'.repeat(40)])
      expect(read(JSON.stringify({ appSha, settings: {} })), appSha).toThrow('must be a full commit SHA');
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
      let m: RegExpExecArray | null;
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

describe('publish, what it hands git and GitHub', () => {
  it('gives the token to the commands that reach GitHub, and to no other', async () => {
    const ci = ciRoot();
    const remote = appRemote({ '.github/workflows/hello.yml': 'old\n' });
    const github = fakeGitHub('jbhirsh/BoardGames', remote.bare);
    const calls: Call[] = [];
    const wrapGit = recording(calls);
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
    const wrapGit = recording(calls);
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
      const failed = (await run({ app: 'sift', ci, remote, github }).catch(
        (error: unknown) => error as Failure,
      )) as Failure;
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
      const failed = (await run({
        app: 'fog-and-frontier',
        ci,
        remote,
        github,
        wrapGit: failing(stderr),
      }).catch((error: unknown) => error as Failure)) as Failure;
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
        if (args.includes('push')) throw null as unknown;
        return g(args, options);
      }) as Git;
    const failed = (await run({ app: 'sift', ci, remote, github, wrapGit }).then(
      () => 'no',
      (error: unknown) => error as Failure,
    )) as Failure;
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
    const failed = (await run({ app: 'sift', ci, remote, github: { ...github, graphql } }).catch(
      (error: unknown) => error as Failure,
    )) as Failure;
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
    const failed = (await run({ app: 'sift', ci, remote, github: { ...github, api } }).catch(
      (error: unknown) => error as Failure,
    )) as Failure;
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
    const api = withExtraFile(github.api);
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

describe('main, each command', () => {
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
      throw null as unknown;
    }) as unknown as Api;
    expect(await main(['check'], { TOKEN_SET: 'true', CI_SHA }, (l) => lines.push(l), { api })).toBe(1);
    expect(lines).toEqual(['::error::null']);
  });
});

describe('sync.ts as a command', () => {
  const script = fileURLToPath(new URL('./sync.ts', import.meta.url));

  it('runs its command from the arguments after the script, and sets the exit code', async () => {
    expect(await runAsScript(script, ['check'], {})).toBe(1);
    expect(await runAsScript(script, [], {})).toBe(2);
  });
});

describe('a retired file, at each step', () => {
  const retiredRoot = (apps: string[]) => {
    const ci = ciRoot();
    const manifest = path.join(ci, 'sync/manifest.json');
    const held = JSON.parse(readFileSync(manifest, 'utf8')) as { retired?: unknown };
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
        api: () => ({ ahead_by: 1, behind_by: 0, files: [{ filename: 'old.yml', status, sha: null }] }),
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
    const deps = { install: () => {}, format: (text: string) => Promise.resolve(text), ciRoot: ciRoot(), git };
    const lines = await prepare(env, deps);
    expect(lines.join('\n')).toContain('Sync .github/pull_request_template.md with jbhirsh/ci');
  });

  it('refuses a synced file that is not text, naming it', async () => {
    const root = appRemote({ '.github/pull_request_template.md': Buffer.from([0xff, 0xfe]) }).checkout();
    const env = { APP: 'sift', APP_ROOT: root, SYNC_OUT: temp() };
    await expect(prepare(env, { install: () => {}, ciRoot: ciRoot(), git })).rejects.toThrow('is not UTF-8 text');
  });
});
