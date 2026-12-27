import path from 'node:path';
import { beforeEach, describe as suite, expect, it, vi } from 'vitest';
import { describe } from './describe.ts';
import {
  appChecks,
  changedFiles,
  comments,
  findingLines,
  formatting,
  message,
  preflight,
  pushCommits,
  realRun,
  realRunAll,
  semgrep,
} from './preflight.ts';
import type { Deps, Ran } from './preflight.ts';

vi.mock('./describe.ts', async (original) => ({
  ...(await original<typeof import('./describe.ts')>()),
  describe: vi.fn(),
}));

const HEAD = 'a'.repeat(40);
const OLD = 'b'.repeat(40);
const GOOD = 'Subject line\n\nWhy it is needed.\n\nCo-Authored-By: Claude <x@y.z>';
const record = (sha: string, message: string, name = 'Jess') =>
  `${sha}\x1f${OLD}\x1f${name}\x1fj@x.y\x1f${message}\n\x1e`;

type Setup = {
  commits?: string;
  files?: string[];
  pull?: boolean;
  behind?: boolean;
  runs?: Record<string, Ran>;
  bodies?: string[];
  prettier?: boolean;
  /** GitHub refuses every call */
  github?: 'down';
  noOriginHead?: boolean;
  defaultBranch?: string;
  remote?: string;
  branch?: string;
};

/** A checkout of o/r on branch `feature`, with PR 7 when asked. */
function setup(over: Setup = {}) {
  const { files = ['src/a.ts'], pull = true, bodies = ['live'] } = over;
  const commits = over.commits ?? record(HEAD, GOOD);
  const patched: unknown[] = [];
  const ran: string[] = [];
  let reads = 0;
  const deps: Deps = {
    root: '/app',
    exists: () => over.prettier ?? true,
    sh: (command, args) => {
      const key = `${command} ${args.join(' ')}`;
      if (key === 'git symbolic-ref --short refs/remotes/origin/HEAD') {
        if (over.noOriginHead) throw new Error('no origin/HEAD');
        return `origin/${over.defaultBranch ?? 'main'}\n`;
      }
      if (key === 'git config --get remote.origin.url') return over.remote ?? 'https://github.com/o/r.git\n';
      if (key === 'git rev-parse --abbrev-ref HEAD') return `${over.branch ?? 'feature'}\n`;
      if (key === 'git rev-parse HEAD') return `${HEAD}\n`;
      if (key === `git fetch --quiet origin ${over.defaultBranch ?? 'main'}`) return '';
      if (key.startsWith('git log')) return commits;
      if (key.startsWith('git diff')) return files.join('\0') + '\0';
      if (key.startsWith('git merge-base --is-ancestor')) {
        // `is-ancestor <head> <pull head>`: succeeds only when GitHub is ahead.
        if (args[2] === HEAD && !over.behind) throw new Error('no');
        return '';
      }
      throw new Error(`unexpected ${key}`);
    },
    api: (method, route, body) => {
      if (over.github === 'down') throw new Error('GitHub access is not enabled');
      if (route.includes('/pulls?')) {
        return pull ? [{ number: 7, base: { ref: 'main' }, head: { sha: OLD }, user: { login: 'j' } }] : [];
      }
      if (route === 'repos/o/r') return { default_branch: 'main' };
      if (method === 'PATCH') {
        patched.push(body);
        return null;
      }
      if (route === 'repos/o/r/pulls/7') return { body: bodies[Math.min(reads++, bodies.length - 1)] };
      throw new Error(`unexpected ${route}`);
    },
    run: (command, args) => {
      ran.push(`${command} ${args.join(' ')}`);
      return over.runs?.[command.split('/').at(-1)!] ?? { status: 0, output: '' };
    },
  };
  return { deps, patched, ran };
}

beforeEach(() => {
  vi.mocked(describe).mockReset();
  vi.mocked(describe).mockResolvedValue({ body: 'live', todo: [] });
});

suite('pushCommits and changedFiles', async () => {
  it('does nothing for a detached HEAD, or a remote that is not GitHub', async () => {
    for (const over of [{ branch: 'HEAD' }, { remote: 'nowhere\n' }]) {
      const s = setup(over);
      expect(await preflight(s.deps)).toEqual({ problems: [], notes: [] });
      expect(s.patched).toEqual([]);
      expect(describe).not.toHaveBeenCalled();
    }
  });

  it('reads each message whole, and marks a bot', async () => {
    const { deps } = setup({
      commits: record(HEAD, GOOD) + record(OLD, 'x\n\ny', 'dependabot[bot]'),
    });
    const out = pushCommits(deps.sh, 'origin/main');
    expect(out.map((c) => [c.sha, c.login, c.message])).toEqual([
      [HEAD.slice(0, 7), '', GOOD],
      [OLD.slice(0, 7), 'dependabot[bot]', 'x\n\ny'],
    ]);
    expect(out[0].parents).toBe(1);
  });

  it('splits changed files on NUL, so a name with spaces survives', async () => {
    expect(changedFiles(setup({ files: ['a b.ts', 'c.md'] }).deps.sh, 'origin/main')).toEqual(['a b.ts', 'c.md']);
  });
});

suite('formatting', async () => {
  it('passes, names the files it would rewrite, or says it was not run', async () => {
    expect(await formatting(setup().deps, [])).toEqual({ problems: [], notes: [] });
    expect((await formatting(setup().deps, ['a.ts'])).problems).toEqual([]);
    const bad = setup({
      runs: {
        prettier: {
          status: 1,
          output: '[warn] src/a.ts\n[warn] Code style issues found in the above file.',
        },
      },
    });
    expect((await formatting(bad.deps, ['src/a.ts'])).problems[0]).toContain('would rewrite src/a.ts');
    expect((await formatting(setup({ prettier: false }).deps, ['a.ts'])).notes[0]).toContain('npm ci');
    const broke = setup({ runs: { prettier: { status: 2, output: 'bad config' } } });
    expect((await formatting(broke.deps, ['a.ts'])).notes[0]).toContain('bad config');
  });
});

suite('semgrep', async () => {
  it('scans only the changed files, and installs Semgrep when it is missing', async () => {
    const s = setup({ files: ['src/a.ts'] });
    let calls = 0;
    const deps: Deps = {
      ...s.deps,
      run: (command, args, ...rest) => {
        calls++;
        if (command === 'semgrep' && args[0] === '--version' && calls === 1) {
          return { status: null, output: 'ENOENT' };
        }
        return s.deps.run(command, args, ...rest);
      },
    };
    expect(await semgrep(deps, ['src/a.ts'])).toEqual({ problems: [], notes: [] });
    expect(s.ran[0]).toBe('pip install --quiet semgrep');
    expect(s.ran.at(-1)).toContain('--error');
    expect(s.ran.at(-1)).toMatch(/src\/a\.ts$/);
  });

  it('runs nothing for files outside the app settings, a finding fails, an error is a note', async () => {
    expect(await semgrep(setup().deps, [])).toEqual({ problems: [], notes: [] });
    const found = setup({ runs: { semgrep: { status: 1, output: 'finding here' } } });
    expect((await semgrep(found.deps, ['a.ts'])).problems[0]).toContain('finding here');
    const broke = setup({ runs: { semgrep: { status: 2, output: 'cannot fetch rules' } } });
    expect(await semgrep(broke.deps, ['a.ts'])).toEqual({
      problems: [],
      notes: ["Semgrep wasn't run: cannot fetch rules"],
    });
    const noPip = setup({
      runs: { semgrep: { status: null, output: '' }, pip: { status: 1, output: '' } },
    });
    expect((await semgrep(noPip.deps, ['a.ts'])).notes[0]).toContain('pip install semgrep');
  });
});

suite('preflight', async () => {
  it('passes a clean push', async () => {
    const { deps, patched } = setup();
    expect(await preflight(deps)).toEqual({ problems: [], notes: [] });
    expect(patched).toEqual([]);
    expect(message({ problems: [], notes: [] })).toBeNull();
  });

  it('holds every tool to one deadline for the whole push', async () => {
    const { deps } = setup();
    const limits: number[] = [];
    await preflight({
      ...deps,
      run: (command, args, cwd, ms) => {
        limits.push(ms);
        return deps.run(command, args, cwd, ms);
      },
    });
    expect(limits.length).toBeGreaterThan(0);
    expect(Math.max(...limits)).toBeLessThanOrEqual(50_000);
  });

  it('lists a long commit subject with the other problems, all at once', async () => {
    const long = 'x'.repeat(80);
    const { deps } = setup({
      commits: record(HEAD, `${long}\n\nbody`),
      runs: { prettier: { status: 1, output: '[warn] src/a.ts' } },
    });
    const why = message(await preflight(deps));
    expect(why).toContain(`commit ${HEAD.slice(0, 7)}`);
    expect(why).toContain('the limit is 72');
    expect(why).toContain('would rewrite src/a.ts');
  });

  it('writes the description before the push and reports what is left', async () => {
    vi.mocked(describe).mockResolvedValue({ body: 'written', todo: ['fill the row'] });
    const { deps, patched } = setup();
    const out = await preflight(deps);
    expect(patched).toEqual([{ body: 'written' }]);
    expect(out.problems).toEqual(['PR description: fill the row']);
  });

  it('starts over when the live description changed meanwhile, and gives up after two', async () => {
    vi.mocked(describe).mockResolvedValue({ body: 'written', todo: [] });
    const once = setup({ bodies: ['v1', 'v2', 'v2', 'v2'] });
    expect((await preflight(once.deps)).problems).toEqual([]);
    expect(once.patched).toEqual([{ body: 'written' }]);
    const racing = setup({ bodies: ['v1', 'v2', 'v3', 'v4'] });
    expect((await preflight(racing.deps)).problems[0]).toContain('changed while it was being written');
    expect(racing.patched).toEqual([]);
  });

  it('writes the description of a rebased branch, whose history no longer holds the PR head', async () => {
    // Neither side is an ancestor of the other: a rebase, not a checkout behind GitHub.
    const { deps, patched } = setup();
    vi.mocked(describe).mockResolvedValue({ body: 'rebased', todo: [] });
    await preflight(deps);
    expect(patched).toEqual([{ body: 'rebased' }]);
  });

  it('leaves the description when the PR is ahead of the checkout, or there is no PR', async () => {
    expect((await preflight(setup({ behind: true }).deps)).notes[0]).toContain('ahead of this checkout');
    const none = setup({ pull: false });
    expect(await preflight(none.deps)).toEqual({ problems: [], notes: [] });
    expect(describe).not.toHaveBeenCalled();
  });
});

suite('appChecks', async () => {
  const app = (scripts: Record<string, string>, fails: string[] = [], modules = true) => {
    const calls: string[] = [];
    const deps = {
      root: '/app',
      exists: () => modules,
      sh: () => '',
      api: () => ({}),
      run: (command: string, args: string[]): Ran => {
        calls.push(`${command} ${args.join(' ')}`);
        if (command === 'node') return { status: 0, output: JSON.stringify(scripts) };
        const name = args[2];
        return fails.includes(name) ? { status: 1, output: `${name} broke\n` } : { status: 0, output: '' };
      },
    } as Deps;
    return { deps, calls };
  };

  it('runs the app scripts CI runs, in order, skipping the ones it lacks', async () => {
    const { deps, calls } = app({ lint: 'x', typecheck: 'y', build: 'z', test: 't' });
    expect(await appChecks(deps, ['src/a.ts'])).toEqual({ problems: [], notes: [] });
    expect(calls.slice(1)).toEqual([
      'npm run --silent lint',
      'npm run --silent typecheck',
      '/app/node_modules/.bin/vitest related --run --passWithNoTests src/a.ts',
    ]);
  });

  it('reports every script that fails, with its output', async () => {
    const { deps } = app({ lint: 'x', typecheck: 'y' }, ['lint', 'typecheck']);
    const result = await appChecks(deps, ['src/a.ts']);
    expect(result.problems).toHaveLength(2);
    expect(result.problems[0]).toContain('npm run lint');
    expect(result.problems[0]).toContain('lint broke');
    expect(result.problems[1]).toContain('npm run typecheck');
  });

  it('runs only the tests that import the changed files, with Jest when it has no Vitest', async () => {
    const { deps, calls } = app({});
    deps.exists = (file: string) => !file.endsWith('vitest');
    await appChecks(deps, ['src/a.ts', 'src/b.ts']);
    expect(calls.slice(1)).toEqual([
      '/app/node_modules/.bin/jest --passWithNoTests --findRelatedTests src/a.ts src/b.ts',
    ]);
  });

  it('runs no tests when nothing changed', async () => {
    const { deps, calls } = app({});
    await appChecks(deps, []);
    expect(calls).toHaveLength(1);
  });

  it('makes a script that cannot finish in its time a note, not a block', async () => {
    const { deps } = app({ lint: 'x' });
    const run = deps.run;
    deps.run = (command, args, cwd, timeout) =>
      command === 'npm' ? { status: null, output: 'timed out' } : run(command, args, cwd, timeout);
    const result = await appChecks(deps, ['src/a.ts']);
    expect(result.problems).toEqual([]);
    expect(result.notes[0]).toContain('npm run lint');
  });

  it('says it was not run, rather than failing, without node_modules', async () => {
    const { deps, calls } = app({ lint: 'x' }, [], false);
    const result = await appChecks(deps, ['src/a.ts']);
    expect(result.problems).toEqual([]);
    expect(result.notes[0]).toContain('node_modules');
    expect(calls).toHaveLength(1);
  });
});

suite('appChecks in parallel', async () => {
  it('starts every check before waiting for any of them', async () => {
    const started: string[] = [];
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => (release = resolve));
    const deps = {
      root: '/app',
      exists: () => true,
      sh: () => '',
      api: () => ({}),
      run: () => ({ status: 0, output: JSON.stringify({ lint: 'x', typecheck: 'y' }) }),
      runAll: async (jobs: { args: string[] }[]) => {
        jobs.forEach((j) => started.push(j.args.join(' ')));
        await gate;
        return jobs.map(() => ({ status: 0, output: '' }));
      },
    } as unknown as Deps;
    const done = appChecks(deps, ['src/a.ts']);
    await Promise.resolve();
    expect(started).toHaveLength(3);
    release();
    expect(await done).toEqual({ problems: [], notes: [] });
  });
});

suite('preflight without GitHub', () => {
  it('still runs the local checks, against the default branch, with a note', async () => {
    const down = setup({ github: 'down', commits: record(HEAD, 'x'.repeat(80)) });
    const result = await preflight(down.deps);
    expect(result.problems.join('\n')).toContain('commit aaaaaaa');
    expect(result.notes[0]).toContain('The PR description was not checked: GitHub said');
    expect(result.notes[0]).toContain('GitHub access is not enabled');
    expect(down.patched).toEqual([]);
  });

  it("reads origin's default branch, whatever it is called", async () => {
    const down = setup({ github: 'down', defaultBranch: 'trunk' });
    expect(await preflight(down.deps)).toMatchObject({ problems: [] });
  });

  it('falls back to main when origin has no default branch recorded', async () => {
    const down = setup({ github: 'down', noOriginHead: true });
    expect(await preflight(down.deps)).toMatchObject({ problems: [] });
  });
});

suite('realRun and realRunAll', () => {
  const node = (code: string, timeoutMs = 10_000) => ({
    command: process.execPath,
    args: ['-e', code],
    cwd: process.cwd(),
    timeoutMs,
  });

  it('runs programs at once and keeps their order, exit codes and output', async () => {
    const ran = await realRunAll([
      node("process.stdout.write('out'); process.stderr.write('err')"),
      node('process.exit(3)'),
    ]);
    expect(ran[0]).toEqual({ status: 0, output: 'outerr' });
    expect(ran[1]).toEqual({ status: 3, output: '' });
  });

  it('runs in the job directory', async () => {
    const [ran] = await realRunAll([{ ...node('process.stdout.write(process.cwd())'), cwd: '/' }]);
    expect(ran.output).toBe('/');
  });

  it('says null, with the reason, for a program that cannot start', async () => {
    const [ran] = await realRunAll([{ ...node(''), command: '/no/such/program' }]);
    expect(ran.status).toBeNull();
    expect(ran.output).toContain('ENOENT');
  });

  it('says null for a program stopped at its time limit, even when it exits with a code on the signal (vitest does)', async () => {
    // A shell traps the signal within milliseconds, so the limit can be short.
    const trap = "trap 'exit 143' TERM; while :; do :; done";
    const [ran] = await realRunAll([{ command: 'sh', args: ['-c', trap], cwd: process.cwd(), timeoutMs: 200 }]);
    expect(ran.status).toBeNull();
  });

  it('runs one program through realRun', async () => {
    const job = node("process.stdout.write('one')");
    expect(await realRun(job.command, job.args, job.cwd, job.timeoutMs)).toEqual({
      status: 0,
      output: 'one',
    });
  });
});

suite('the comments of the changed files', () => {
  const none = { problems: [], notes: [] };

  it('runs the check of this repo on them, in the app', async () => {
    const run = vi.fn(async (): Promise<Ran> => ({ status: 0, output: '' }));
    const deps = { ...setup().deps, run };
    expect(await comments(deps, ['a.ts', 'b.sh'])).toEqual(none);
    const script = path.resolve(import.meta.dirname, '../prose/comments.ts');
    expect(run).toHaveBeenCalledWith(process.execPath, [script, 'a.ts', 'b.sh'], '/app', expect.any(Number));
  });

  it('runs nothing with no files, as that would read them all', async () => {
    const run = vi.fn(async (): Promise<Ran> => ({ status: 0, output: '' }));
    expect(await comments({ ...setup().deps, run }, [])).toEqual(none);
    expect(run).not.toHaveBeenCalled();
  });

  const given = (output: string, status: number | null = 1) =>
    comments({ ...setup().deps, run: async () => ({ status, output }) }, ['a.ts']);

  it('blocks on findings, cut to 40 lines', async () => {
    const lines = Array.from({ length: 45 }, (_, i) => `a.ts:${i}: long`);
    const found = await given(`${lines.join('\n')}\ncomments: 45 to fix.\n`);
    expect(found).toEqual({ problems: [`comments:\n${lines.slice(0, 40).join('\n')}`], notes: [] });
    expect((await given('\na.ts:1: long\ncomments: 1 to fix.\n\n')).problems).toEqual([
      'comments:\na.ts:1: long\ncomments: 1 to fix.',
    ]);
  });

  it('only notes a check that crashed or never finished', async () => {
    for (const output of ['boom', 'x comments: 1 to fix.', 'comments: 1 to fix. x', 'comments: x to fix.']) {
      expect(await given(output)).toEqual({ problems: [], notes: [`The comments weren't checked: ${output}`] });
    }
    expect((await given('a\nb', null)).notes).toEqual(["The comments weren't checked: a | b"]);
  });
});

suite('preflight with recorded passes', () => {
  const scripts = { lint: 'x', typecheck: 'x' };
  const ok = { status: 0, output: '' };

  /** An app with two scripts, a key that reads `keys` in turn, and the passes in `done`. */
  function app(done: string[], keys: (string | null)[] = ['k'], runs: Record<string, Ran> = {}) {
    const ran: string[] = [];
    const recorded: string[] = [];
    let reads = 0;
    const { deps } = setup();
    deps.run = (_command, args) => {
      if (args[0] === '-p') return { status: 0, output: JSON.stringify(scripts) };
      ran.push(args[2]);
      return runs[args[2]] ?? ok;
    };
    deps.exists = (file) => !file.includes('.bin');
    deps.passes = {
      key: () => keys[Math.min(reads++, keys.length - 1)],
      passed: (_key, check) => done.includes(check.command.at(-1)!),
      record: (key, check) => void recorded.push(`${key} ${check.command.join(' ')}`),
    };
    return { deps, ran, recorded };
  }

  it('runs only what has not passed on this content, and records what passes', async () => {
    const { deps, ran, recorded } = app(['lint']);
    expect(await appChecks(deps, [])).toEqual({ problems: [], notes: [] });
    expect(ran).toEqual(['typecheck']);
    expect(recorded).toEqual(['k npm run --silent typecheck']);
  });

  it('records neither a failure nor a check that did not finish, and still blocks the failure', async () => {
    const { deps, recorded } = app([], ['k'], {
      lint: { status: 1, output: 'bad' },
      typecheck: { status: null, output: 'slow' },
    });
    const result = await appChecks(deps, []);
    expect(result.problems).toEqual([expect.stringContaining('`npm run lint` fails')]);
    expect(recorded).toEqual([]);
  });

  it('records nothing when the content changed while the checks ran', async () => {
    const { deps, recorded } = app([], ['before', 'after']);
    await appChecks(deps, []);
    expect(recorded).toEqual([]);
  });

  it('runs everything when the content cannot be named', async () => {
    const { deps, ran, recorded } = app(['lint', 'typecheck'], [null]);
    await appChecks(deps, []);
    expect(ran).toEqual(['lint', 'typecheck']);
    expect(recorded).toEqual([]);
  });

  it('records a pass beside a failure', async () => {
    const { deps, recorded } = app([], ['k'], { typecheck: { status: 1, output: 'bad' } });
    await appChecks(deps, []);
    expect(recorded).toEqual(['k npm run --silent lint']);
  });

  it('reads the content again only when something passed', async () => {
    const failed = { status: 1, output: 'bad' };
    const { deps } = app([], ['k'], { lint: failed, typecheck: failed });
    const key = vi.spyOn(deps.passes!, 'key');
    await appChecks(deps, []);
    expect(key).toHaveBeenCalledTimes(1);
  });

  it('names no content when there is nothing to check', async () => {
    const { deps } = app([]);
    const key = vi.spyOn(deps.passes!, 'key');
    deps.run = () => ({ status: 0, output: '{}' });
    await appChecks(deps, []);
    expect(key).not.toHaveBeenCalled();
  });

  it("records the related tests as the runner's own command line, with its files", async () => {
    const { deps } = app([]);
    deps.exists = () => true;
    const checks: unknown[] = [];
    deps.passes!.record = (_key, check) => void checks.push(check);
    await appChecks(deps, ['src/a.ts']);
    expect(checks.at(-1)).toEqual({
      command: ['vitest', 'related', '--run', '--passWithNoTests'],
      files: ['src/a.ts'],
    });
  });

  it('gives each check the budget, less what follows it', async () => {
    const limits: number[] = [];
    const { deps } = setup();
    deps.run = (_command, args, _cwd, ms) => {
      if (args[0] === '-p') return { status: 0, output: JSON.stringify(scripts) };
      limits.push(ms);
      return ok;
    };
    deps.exists = (file) => !file.includes('.bin');
    await appChecks(deps, []);
    expect(limits).toEqual([45_000, 45_000]);
  });
});

suite('findingLines', () => {
  it('gives the tail when either box is missing, or both are on one line', () => {
    for (const output of ['a\nb\nc\nScan Summary', 'a\nCode Finding Scan Summary\nb']) {
      expect(findingLines(output)).toEqual(output.split('\n'));
    }
  });

  it('gives the lines between the boxes, without the blank ones', () => {
    expect(findingLines('x\n Code Finding \n top\n one  \n\n two\n bottom\n Scan Summary')).toEqual([' one', ' two']);
  });
});
