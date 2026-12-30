// The sync on real git and as a command, with a fake GitHub API. sync.test.ts has the rest, on
// repositories in memory.

import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { importOnly } from '../lib/test-script.ts';
import { writeFiles } from '../review/testApp.ts';
import { CI_ROOT } from './manifest.ts';
import { BRANCH } from './plan.ts';
import { check, dryRun, main } from './sync.ts';
import { ghGraphql } from './merge.ts';
import { gitIn } from './git.ts';
import { PERSON } from './test-git.ts';
import type { Api } from '../lib/comment.ts';
import type { Git } from './git.ts';
import {
  CI_SHA,
  HELLO,
  SETTINGS,
  TEMPLATE,
  appRemote,
  ciRoot,
  fakeGitHub,
  run,
  temp,
  temps,
  world,
  setup,
} from './test-sync.ts';
import type { Remote } from './test-sync.ts';
import type { Json } from '../lib/test-json.ts';

afterEach(() => {
  for (const dir of temps.splice(0)) rmSync(dir, { recursive: true, force: true });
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
});

describe('gitIn', () => {
  it('raises a refusal with what git said, not printed past the caller', () => {
    const stderr = expect.stringContaining('not a git repository') as unknown;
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
    expect(JSON.parse(readFileSync(log, 'utf8')) as Json).toEqual({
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
    expect(JSON.parse(seen.input) as Json).toEqual({ query: 'query { x }', variables: { a: 1 } });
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
