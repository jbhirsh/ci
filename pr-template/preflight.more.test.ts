// More of preflight.ts, pinned case by case: how it reads the log, what it asks of Prettier and
// Semgrep and of whom, and what it says for each way a checkout can stand to its PR.

import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { beforeEach, describe as suite, expect, it, vi } from 'vitest';
import { describe } from './describe.ts';
import {
  formatting,
  message,
  preflight,
  pushCommits,
  realExists,
  realRun,
  findingLines,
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

beforeEach(() => {
  vi.mocked(describe).mockReset();
  vi.mocked(describe).mockResolvedValue({ body: 'live', todo: [] });
});

/** Deps for a checkout that answers `git` from a table, and records every program it runs. */
function fake(
  over: {
    root?: string;
    answers?: Record<string, string | Error>;
    runs?: Record<string, Ran>;
    exists?: boolean;
    pullHead?: string;
    pull?: boolean;
  } = {},
) {
  const { pull = true } = over;
  const ran: { command: string; args: string[]; cwd: string; timeout: number }[] = [];
  const asked: string[] = [];
  const answers: Record<string, string | Error> = {
    'git config --get remote.origin.url': 'https://github.com/o/r.git\n',
    'git rev-parse --abbrev-ref HEAD': 'feature\n',
    'git rev-parse HEAD': `${HEAD}\n`,
    'git fetch --quiet origin main': '',
    'git merge-base --is-ancestor': new Error('not an ancestor'),
    ...over.answers,
  };
  const deps: Deps = {
    root: over.root ?? '/nonexistent-app',
    exists: () => over.exists ?? true,
    sh: (command, args) => {
      const key = `${command} ${args.join(' ')}`;
      asked.push(key);
      for (const [prefix, out] of Object.entries(answers)) {
        if (!key.startsWith(prefix)) continue;
        if (out instanceof Error) throw out;
        return out;
      }
      if (args[0] === 'log') return '';
      if (args[0] === 'diff') return '';
      throw new Error(`unexpected ${key}`);
    },
    api: (_method, route) => {
      asked.push(`api ${route}`);
      if (route.includes('/pulls?')) {
        return pull
          ? [
              {
                number: 7,
                base: { ref: 'main' },
                head: { sha: over.pullHead ?? OLD },
                user: { login: 'j' },
              },
            ]
          : [];
      }
      if (route === 'repos/o/r') return { default_branch: 'main' };
      if (route === 'repos/o/r/pulls/7') return { body: 'live' };
      throw new Error(`unexpected ${route}`);
    },
    run: (command, args, cwd, timeout) => {
      ran.push({ command, args, cwd, timeout });
      return over.runs?.[command.split('/').at(-1) as string] ?? { status: 0, output: '' };
    },
  };
  return { deps, ran, asked };
}

const log = (...records: string[]) => records.join('');
const record = (sha: string, parents: string, message: string, name = 'Jess') =>
  `${sha}\x1f${parents}\x1f${name}\x1fj@x.y\x1f${message}\x1e`;

suite('pushCommits, from the log', () => {
  it('takes the commits and no blank record after the last', () => {
    const { deps } = fake({
      answers: { 'git log': `${record(HEAD, OLD, GOOD)}\n\n` },
    });
    expect(pushCommits(deps.sh, 'origin/main')).toHaveLength(1);
    const two = fake({
      answers: { 'git log': `${record(HEAD, OLD, GOOD)}\n${record(OLD, '', 'x')}` },
    });
    expect(pushCommits(two.deps.sh, 'origin/main').map((c) => c.sha)).toEqual([
      HEAD.slice(0, 7),
      OLD.slice(0, 7),
    ]);
  });

  it('counts the parents by their spaces, a root commit as none', () => {
    const { deps } = fake({
      answers: {
        'git log': log(
          record('1'.repeat(40), '', 'a'),
          record('2'.repeat(40), ' x  y ', 'b'),
          record('3'.repeat(40), 'x', 'c'),
        ),
      },
    });
    expect(pushCommits(deps.sh, 'origin/main').map((c) => c.parents)).toEqual([0, 2, 1]);
  });

  it('strips every newline that ends a message, and only those', () => {
    const { deps } = fake({
      answers: { 'git log': record(HEAD, OLD, 'subject\n\nbody\n\n\n') },
    });
    expect(pushCommits(deps.sh, 'origin/main')[0].message).toBe('subject\n\nbody');
  });

  it('asks for the range from the base to HEAD, oldest first', () => {
    const { deps, asked } = fake({ answers: { 'git log': '' } });
    pushCommits(deps.sh, 'origin/dev');
    expect(asked).toEqual([
      'git log --reverse --format=%H%x1f%P%x1f%an%x1f%ae%x1f%B%x1e origin/dev..HEAD',
    ]);
  });
});

suite('formatting, in detail', () => {
  it('runs nothing for no files, even with no Prettier to run', async () => {
    const none = fake({ exists: false });
    expect(await formatting(none.deps, [])).toEqual({ problems: [], notes: [] });
    expect(none.ran).toEqual([]);
  });

  it("says Prettier was not run when the app has none, and runs it by the app's own path", async () => {
    const missing = fake({ exists: false, root: '/app' });
    expect(await formatting(missing.deps, ['a.ts'])).toEqual({
      problems: [],
      notes: ["Prettier wasn't run: the app's node_modules has none (npm ci)."],
    });
    const there = fake({ root: '/app' });
    await formatting(there.deps, ['a b.ts', 'c.md']);
    expect(there.ran).toEqual([
      {
        command: '/app/node_modules/.bin/prettier',
        args: [
          '--check',
          '--ignore-unknown',
          '--no-error-on-unmatched-pattern',
          '--',
          'a b.ts',
          'c.md',
        ],
        cwd: '/app',
        timeout: 60_000,
      },
    ]);
  });

  it('lists the files Prettier names, and not its summary lines', async () => {
    const out = [
      'Checking formatting...',
      '[warn] src/a.ts',
      '[warn] docs/b.md',
      '[warn] Code style issues found in 2 files. Run Prettier with --write to fix.',
      '[warn] x [warn] Code style issues',
      '',
    ].join('\n');
    const ran = fake({ runs: { prettier: { status: 1, output: out } } });
    expect(await formatting(ran.deps, ['src/a.ts', 'docs/b.md'])).toEqual({
      problems: [
        'formatting: Prettier would rewrite src/a.ts, docs/b.md, x [warn] Code style issues. Run `npx prettier --write src/a.ts docs/b.md x [warn] Code style issues` and amend the commit that owns each.',
      ],
      notes: [],
    });
    const summaryOnly = fake({
      runs: { prettier: { status: 1, output: '[warn] Run Prettier with --write to fix.\n' } },
    });
    expect((await formatting(summaryOnly.deps, ['a.ts'])).problems).toEqual([]);
  });

  it('is a note, not a problem, unless Prettier exited 1 with files to name', async () => {
    const named = '[warn] src/a.ts\n[warn] Code style issues found in the above file.';
    for (const status of [2, null, 127]) {
      const out = await formatting(fake({ runs: { prettier: { status, output: named } } }).deps, [
        'a.ts',
      ]);
      expect(out.problems, String(status)).toEqual([]);
      expect(out.notes, String(status)).toHaveLength(1);
    }
    const none = await formatting(
      fake({ runs: { prettier: { status: 1, output: 'boom' } } }).deps,
      ['a.ts'],
    );
    expect(none).toEqual({ problems: [], notes: ["Prettier wasn't run: boom"] });
  });

  it('keeps the last 15 non-blank lines of a failed run, joined', async () => {
    const lines = Array.from({ length: 20 }, (_, i) => `line ${i + 1}`);
    const out = lines.flatMap((l) => [l, '', '  ']).join('\n');
    const ran = fake({ runs: { prettier: { status: 2, output: out } } });
    expect((await formatting(ran.deps, ['a.ts'])).notes).toEqual([
      `Prettier wasn't run: ${lines.slice(5).join(' | ')}`,
    ]);
  });
});

suite('semgrep, in detail', () => {
  /** An app checkout whose ci.json scopes Semgrep to these paths. */
  const app = (paths: string[]) => {
    const root = mkdtempSync(path.join(tmpdir(), 'preflight-'));
    mkdirSync(path.join(root, '.github'));
    writeFileSync(path.join(root, '.github/ci.json'), JSON.stringify({ semgrep: { paths } }));
    return root;
  };

  it('scans the changed files inside the app’s paths, a path itself or under it', async () => {
    const root = app(['src/', 'docs/x.md', 'lib']);
    const { deps, ran } = fake({ root });
    await semgrep(deps, [
      'src/a.ts',
      'srcx/b.ts',
      'docs/x.md',
      'docs/x.md2',
      'lib/c.ts',
      'other.ts',
    ]);
    expect(ran).toHaveLength(2);
    expect(ran[0]).toMatchObject({ command: 'semgrep', args: ['--version'], timeout: 30_000 });
    expect(ran[1].command).toBe('semgrep');
    expect(ran[1].timeout).toBe(40_000);
    expect(ran[1].cwd).toBe(root);
    expect(ran[1].args.slice(-3)).toEqual(['src/a.ts', 'docs/x.md', 'lib/c.ts']);
  });

  it('scans every changed file when the app sets no paths', async () => {
    const { deps, ran } = fake({ root: app([]) });
    await semgrep(deps, ['a.ts', 'b/c.ts']);
    expect(ran[1].args.slice(-2)).toEqual(['a.ts', 'b/c.ts']);
  });

  it('runs nothing when no changed file is in the paths', async () => {
    const { deps, ran } = fake({ root: app(['src']) });
    expect(await semgrep(deps, ['other.ts'])).toEqual({ problems: [], notes: [] });
    expect(ran).toEqual([]);
  });

  it('installs Semgrep only when its version check fails, and says when that fails too', async () => {
    const present = fake({ root: app([]) });
    await semgrep(present.deps, ['a.ts']);
    expect(present.ran.map((r) => r.command)).toEqual(['semgrep', 'semgrep']);
    const missing = fake({
      root: app([]),
      runs: { semgrep: { status: 127, output: '' }, pip: { status: 1, output: '' } },
    });
    expect(await semgrep(missing.deps, ['a.ts'])).toEqual({
      problems: [],
      notes: ["Semgrep wasn't run: it isn't installed and `pip install semgrep` failed."],
    });
    expect(missing.ran.map((r) => r.command)).toEqual(['semgrep', 'pip']);
    expect(missing.ran[1]).toMatchObject({
      args: ['install', '--quiet', 'semgrep'],
      timeout: 40_000,
    });
  });

  it('reports a finding as a problem and anything else as a note', async () => {
    const found = fake({
      root: app([]),
      runs: { semgrep: { status: 1, output: 'a\n\nb\n' } },
    });
    // The version check is the same run, so a failing semgrep fails it too: install, then scan.
    expect(await semgrep(found.deps, ['a.ts'])).toEqual({
      problems: ['Semgrep found:\na\nb'],
      notes: [],
    });
  });

  it('shows the finding itself, not the scan summary that follows it', () => {
    const output = [
      '  Scanning 3 files',
      '┌────────────────┐',
      '│ 1 Code Finding │',
      '└────────────────┘',
      '                ',
      '    sync/plan.ts',
      '    ❯❱ some.rule',
      '          122┆ at = at[segment];',
      '',
      '┌──────────────┐',
      '│ Scan Summary │',
      '└──────────────┘',
      ' • Findings: 1 (1 blocking)',
    ].join('\n');
    expect(findingLines(output)).toEqual([
      '    sync/plan.ts',
      '    ❯❱ some.rule',
      '          122┆ at = at[segment];',
    ]);
    expect(findingLines('x\ny\n')).toEqual(['x', 'y']);
    expect(findingLines('┌\n│ Scan Summary │\n│ 1 Code Finding │')).toEqual([
      '┌',
      '│ Scan Summary │',
      '│ 1 Code Finding │',
    ]);
  });
});

suite('preflight, how it stands to its checkout', () => {
  it('has nothing to say about a detached HEAD, whatever the newline after it', async () => {
    const { deps, asked } = fake({ answers: { 'git rev-parse --abbrev-ref HEAD': 'HEAD\n' } });
    expect(await preflight(deps)).toEqual({ problems: [], notes: [] });
    expect(asked.filter((a) => a.startsWith('api') || a.includes('fetch'))).toEqual([]);
  });

  it('has nothing to say about a remote it cannot read, even on a branch', async () => {
    const { deps, asked } = fake({ answers: { 'git config --get remote.origin.url': '\n' } });
    expect(await preflight(deps)).toEqual({ problems: [], notes: [] });
    expect(asked.filter((a) => a.startsWith('api') || a.includes('fetch'))).toEqual([]);
  });

  it('fetches the PR’s base, or the default branch when there is no PR', async () => {
    const withPull = fake();
    await preflight(withPull.deps);
    expect(withPull.asked).toContain('git fetch --quiet origin main');
    const none = fake({ pull: false });
    await preflight(none.deps);
    expect(none.asked).toContain('api repos/o/r');
    expect(none.asked).toContain('git fetch --quiet origin main');
  });

  it('writes the description when HEAD is the PR’s head, and not when it is behind', async () => {
    const same = fake({
      pullHead: HEAD,
      answers: { 'git merge-base --is-ancestor': '' },
    });
    await preflight(same.deps);
    expect(describe).toHaveBeenCalledTimes(1);
    vi.mocked(describe).mockClear();
    const behind = fake({ answers: { 'git merge-base --is-ancestor': '' } });
    const out = await preflight(behind.deps);
    expect(describe).not.toHaveBeenCalled();
    expect(out).toEqual({
      problems: [],
      notes: [
        "The PR description was not written: GitHub's branch is ahead of this checkout (pull it).",
      ],
    });
  });

  it('writes the description of a rebased branch', async () => {
    await preflight(fake().deps);
    expect(describe).toHaveBeenCalledTimes(1);
  });

  it('gives the description the checkout’s own git and API, and no log', async () => {
    const { deps } = fake();
    await preflight(deps);
    const options = vi.mocked(describe).mock.calls[0][1];
    expect(options?.sh).toBe(deps.sh);
    expect(options?.api).toBe(deps.api);
    expect(options?.log?.('anything')).toBeUndefined();
  });

  it('puts the notes of every check in the result, after the problems', async () => {
    const { deps } = fake({
      exists: false,
      pull: false,
      answers: { 'git diff': 'a.ts\0' },
    });
    expect(await preflight(deps)).toEqual({
      problems: [],
      notes: ["Prettier wasn't run: the app's node_modules has none (npm ci)."],
    });
  });
});

suite('message', () => {
  it('lists the problems, then the notes in brackets', () => {
    expect(message({ problems: ['p1', 'p2'], notes: ['n1'] })).toBe(
      'Preflight: this push would fail CI. Fix all of it, then push again:\n  - p1\n  - p2\n  (n1)',
    );
    expect(message({ problems: [], notes: ['n1'] })).toBeNull();
  });
});

suite('realRun and realExists', () => {
  const node = process.execPath;

  it('runs a program in a directory and returns its status and both outputs', async () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'run-'));
    const out = await realRun(
      node,
      ['-e', 'console.log(process.cwd()); console.error("err"); process.exitCode = 3'],
      dir,
      30_000,
    );
    expect(out.status).toBe(3);
    expect(out.output).toMatch(/\n?err\n$/);
    expect(out.output.split('\n')[0]).toBe(realpathSync(dir));
  });

  it('takes more than a megabyte of output', async () => {
    const out = await realRun(
      node,
      ['-e', 'process.stdout.write("x".repeat(2e6))'],
      tmpdir(),
      30_000,
    );
    expect(out.status).toBe(0);
    expect(out.output).toHaveLength(2e6);
  });

  it('gives no status for a program that cannot start, or is stopped by its timeout', async () => {
    const missing = await realRun('/nonexistent/program', [], tmpdir(), 30_000);
    expect(missing.status).toBeNull();
    expect(missing.output).toContain('ENOENT');
    expect(missing.output).not.toContain('null');
    const slow = await realRun(node, ['-e', 'setInterval(() => {}, 1000)'], tmpdir(), 100);
    expect(slow.status).toBeNull();
    expect(slow.output).toContain('Command failed');
  });

  it('says whether a file exists', () => {
    expect(realExists(import.meta.filename)).toBe(true);
    expect(realExists(`${import.meta.filename}.none`)).toBe(false);
  });
});
