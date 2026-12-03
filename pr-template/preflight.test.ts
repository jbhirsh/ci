import { beforeEach, describe as suite, expect, it, vi } from 'vitest';
import { describe } from './describe.ts';
import { changedFiles, formatting, message, preflight, pushCommits, semgrep } from './preflight.ts';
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
      if (key === 'git config --get remote.origin.url') return 'https://github.com/o/r.git\n';
      if (key === 'git rev-parse --abbrev-ref HEAD') return 'feature\n';
      if (key === 'git rev-parse HEAD') return `${HEAD}\n`;
      if (key === 'git fetch --quiet origin main') return '';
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
      if (route.includes('/pulls?')) {
        return pull
          ? [{ number: 7, base: { ref: 'main' }, head: { sha: OLD }, user: { login: 'j' } }]
          : [];
      }
      if (route === 'repos/o/r') return { default_branch: 'main' };
      if (method === 'PATCH') {
        patched.push(body);
        return null;
      }
      if (route === 'repos/o/r/pulls/7')
        return { body: bodies[Math.min(reads++, bodies.length - 1)] };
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

suite('pushCommits and changedFiles', () => {
  it('reads each message whole, and marks a bot', () => {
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

  it('splits changed files on NUL, so a name with spaces survives', () => {
    expect(changedFiles(setup({ files: ['a b.ts', 'c.md'] }).deps.sh, 'origin/main')).toEqual([
      'a b.ts',
      'c.md',
    ]);
  });
});

suite('formatting', () => {
  it('passes, names the files it would rewrite, or says it was not run', () => {
    expect(formatting(setup().deps, [])).toEqual({ problems: [], notes: [] });
    expect(formatting(setup().deps, ['a.ts']).problems).toEqual([]);
    const bad = setup({
      runs: {
        prettier: {
          status: 1,
          output: '[warn] src/a.ts\n[warn] Code style issues found in the above file.',
        },
      },
    });
    expect(formatting(bad.deps, ['src/a.ts']).problems[0]).toContain('would rewrite src/a.ts');
    expect(formatting(setup({ prettier: false }).deps, ['a.ts']).notes[0]).toContain('npm ci');
    const broke = setup({ runs: { prettier: { status: 2, output: 'bad config' } } });
    expect(formatting(broke.deps, ['a.ts']).notes[0]).toContain('bad config');
  });
});

suite('semgrep', () => {
  it('scans only the changed files, and installs Semgrep when it is missing', () => {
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
    expect(semgrep(deps, ['src/a.ts'])).toEqual({ problems: [], notes: [] });
    expect(s.ran[0]).toBe('pip install --quiet semgrep');
    expect(s.ran.at(-1)).toContain('--error');
    expect(s.ran.at(-1)).toMatch(/src\/a\.ts$/);
  });

  it('runs nothing for files outside the app settings, a finding fails, an error is a note', () => {
    expect(semgrep(setup().deps, [])).toEqual({ problems: [], notes: [] });
    const found = setup({ runs: { semgrep: { status: 1, output: 'finding here' } } });
    expect(semgrep(found.deps, ['a.ts']).problems[0]).toContain('finding here');
    const broke = setup({ runs: { semgrep: { status: 2, output: 'cannot fetch rules' } } });
    expect(semgrep(broke.deps, ['a.ts'])).toEqual({
      problems: [],
      notes: ["Semgrep wasn't run: cannot fetch rules"],
    });
    const noPip = setup({
      runs: { semgrep: { status: null, output: '' }, pip: { status: 1, output: '' } },
    });
    expect(semgrep(noPip.deps, ['a.ts']).notes[0]).toContain('pip install semgrep');
  });
});

suite('preflight', () => {
  it('passes a clean push', async () => {
    const { deps, patched } = setup();
    expect(await preflight(deps)).toEqual({ problems: [], notes: [] });
    expect(patched).toEqual([]);
    expect(message({ problems: [], notes: [] })).toBeNull();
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
    expect((await preflight(racing.deps)).problems[0]).toContain(
      'changed while it was being written',
    );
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
    expect((await preflight(setup({ behind: true }).deps)).notes[0]).toContain(
      'ahead of this checkout',
    );
    const none = setup({ pull: false });
    expect(await preflight(none.deps)).toEqual({ problems: [], notes: [] });
    expect(describe).not.toHaveBeenCalled();
  });
});
