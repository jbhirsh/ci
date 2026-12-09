// Cases of preflight.ts the other test files leave open: the program lists it hands out, the
// deadline each one gets, a path that ends in a folder, and the base a checkout falls back to.

import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe as suite, expect, it, vi } from 'vitest';
import { describe } from './describe.ts';
import { appChecks, preflight, pushCommits, semgrep } from './preflight.ts';
import type { Deps, Job, Ran } from './preflight.ts';

vi.mock('./describe.ts', async (original) => ({
  ...(await original<typeof import('./describe.ts')>()),
  describe: vi.fn(),
}));

const HEAD = 'a'.repeat(40);
const OLD = 'b'.repeat(40);

beforeEach(() => {
  vi.mocked(describe).mockReset();
  vi.mocked(describe).mockResolvedValue({ body: 'live', todo: [] });
});
afterEach(() => {
  vi.useRealTimers();
});

const ok: Ran = { status: 0, output: '' };

suite('pushCommits', () => {
  it('counts a parent field of only spaces as no parent', () => {
    const sh = () => `${HEAD}\x1f   \x1fJess\x1fj@x.y\x1fSubject\x1e`;
    expect(pushCommits(sh, 'origin/main')[0].parents).toBe(0);
  });
});

suite('appChecks, what it runs', () => {
  const app = (over: { exists?: (file: string) => boolean; runs?: Record<string, Ran> } = {}) => {
    const calls: { command: string; args: string[] }[] = [];
    const deps: Deps = {
      root: '/app',
      exists: over.exists ?? (() => true),
      sh: () => '',
      api: () => ({}),
      run: (command, args) => {
        calls.push({ command, args });
        if (command === 'node') return { status: 0, output: '{"lint":"x"}' };
        return over.runs?.[command] ?? ok;
      },
    };
    return { deps, calls };
  };

  it('reads the scripts with node -p, and runs no tests with neither Vitest nor Jest', async () => {
    const { deps, calls } = app({ exists: (file) => file === '/app/node_modules' });
    await appChecks(deps, ['src/a.ts']);
    expect(calls[0]).toEqual({
      command: 'node',
      args: ['-p', "JSON.stringify(require('./package.json').scripts ?? {})"],
    });
    expect(calls.map((c) => c.command)).toEqual(['node', 'npm']);
  });

  it('names the tests that fail as the related tests, not as a script', async () => {
    const { deps } = app({
      runs: { '/app/node_modules/.bin/vitest': { status: 1, output: 'boom' } },
    });
    const out = await appChecks(deps, ['src/a.ts']);
    expect(out.problems).toEqual(["the related tests fails, as CI's would:\nboom"]);
  });
});

suite('semgrep, a path that is a folder inside a folder', () => {
  it('scans what is under it', async () => {
    const root = mkdtempSync(path.join(tmpdir(), 'preflight-survivors-'));
    mkdirSync(path.join(root, '.github'));
    writeFileSync(
      path.join(root, '.github/ci.json'),
      JSON.stringify({ semgrep: { paths: ['a/b/'] } }),
    );
    const ran: string[][] = [];
    const deps: Deps = {
      root,
      exists: () => true,
      sh: () => '',
      api: () => ({}),
      run: (_command, args) => {
        ran.push(args);
        return ok;
      },
    };
    await semgrep(deps, ['a/b/c.ts', 'ab/c.ts', 'a/x.ts']);
    expect(ran.at(-1)?.slice(-1)).toEqual(['a/b/c.ts']);
    expect(ran.at(-1)?.slice(-2, -1)).not.toEqual(['ab/c.ts']);
  });
});

/** A checkout of o/r on `feature`, whose PR 7 (when `pull`) is at OLD. */
function checkout(over: { originHead?: string | Error; pull?: boolean; api?: 'down' } = {}) {
  const limits: number[] = [];
  const jobLimits: number[] = [];
  const asked: string[] = [];
  const deps: Deps = {
    root: '/app',
    exists: () => true,
    sh: (command, args) => {
      const key = `${command} ${args.join(' ')}`;
      asked.push(key);
      if (key === 'git config --get remote.origin.url') return 'https://github.com/o/r.git\n';
      if (key === 'git rev-parse --abbrev-ref HEAD') return 'feature\n';
      if (key === 'git rev-parse HEAD') return `${HEAD}\n`;
      if (key === 'git symbolic-ref --short refs/remotes/origin/HEAD') {
        if (over.originHead instanceof Error) throw over.originHead;
        return `${over.originHead ?? 'origin/main'}\n`;
      }
      if (key.startsWith('git fetch')) return '';
      if (key.startsWith('git log') || key.startsWith('git diff')) return '';
      if (key.startsWith('git merge-base')) throw new Error('no');
      throw new Error(`unexpected ${key}`);
    },
    api: (_method, route) => {
      if (over.api === 'down') throw new Error('down');
      if (route.includes('/pulls?')) {
        return over.pull
          ? [{ number: 7, base: { ref: 'main' }, head: { sha: OLD }, user: { login: 'j' } }]
          : [];
      }
      if (route === 'repos/o/r') return { default_branch: 'main' };
      if (route === 'repos/o/r/pulls/7') return { body: 'live' };
      throw new Error(`unexpected ${route}`);
    },
    run: (command, _args, _cwd, ms) => {
      limits.push(ms);
      if (command === 'node') return { status: 0, output: '{"lint":"x"}' };
      return ok;
    },
  };
  return { deps, limits, jobLimits, asked };
}

suite('the deadline', () => {
  it('gives each program its own limit while the budget lasts', async () => {
    const { deps, limits } = checkout();
    await preflight(deps);
    expect(limits).toContain(45_000);
    expect(limits).toContain(15_000);
  });

  it('gives a program at least a second once the budget is spent', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(0);
    const { deps, limits } = checkout();
    const slow: Deps = {
      ...deps,
      sh: (command, args) => {
        // Everything git does takes the rest of the budget.
        vi.setSystemTime(Date.now() + 60_000);
        return deps.sh(command, args);
      },
    };
    await preflight(slow);
    expect(limits.length).toBeGreaterThan(0);
    expect(new Set(limits)).toEqual(new Set([1000]));
  });

  it('cuts the limits of the programs it runs at the same time too', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(0);
    const { deps } = checkout();
    const seen: number[][] = [];
    const slow: Deps = {
      ...deps,
      sh: (command, args) => {
        vi.setSystemTime(Date.now() + 60_000);
        return deps.sh(command, args);
      },
      runAll: (jobs: Job[]) => {
        seen.push(jobs.map((j) => j.timeoutMs));
        return Promise.resolve(jobs.map(() => ok));
      },
    };
    await preflight(slow);
    expect(seen).toEqual([[1000]]);
  });

  it('hands the jobs over with their own limits while the budget lasts', async () => {
    const { deps } = checkout();
    const seen: number[][] = [];
    await preflight({
      ...deps,
      runAll: (jobs: Job[]) => {
        seen.push(jobs.map((j) => j.timeoutMs));
        return Promise.resolve(jobs.map(() => ok));
      },
    });
    expect(seen).toEqual([[45_000]]);
  });

  it('runs the jobs one by one when there is no runAll', async () => {
    const { deps, limits } = checkout();
    expect(await preflight(deps)).toEqual({ problems: [], notes: [] });
    expect(limits.filter((ms) => ms === 45_000)).toHaveLength(1);
  });
});

suite('the base a checkout falls back to', () => {
  it('takes origin/HEAD without its leading origin/, and only that', async () => {
    for (const [head, base] of [
      ['origin/dev', 'dev'],
      ['upstream/origin/main', 'upstream/origin/main'],
    ]) {
      const { deps, asked } = checkout({ originHead: head, api: 'down' });
      const out = await preflight(deps);
      expect(out.notes[0]).toContain('The PR description was not checked');
      expect(asked).toContain(`git fetch --quiet origin ${base}`);
    }
  });
});

suite('description, when it keeps changing', () => {
  it('answers with no notes', async () => {
    vi.mocked(describe).mockResolvedValue({ body: 'written', todo: [] });
    const { deps } = checkout({ pull: true });
    let reads = 0;
    const racing: Deps = {
      ...deps,
      api: (method, route, body) =>
        route === 'repos/o/r/pulls/7' ? { body: `v${reads++}` } : deps.api(method, route, body),
    };
    const out = await preflight(racing);
    expect(out.notes).toEqual([]);
    expect(out.problems.join('\n')).toContain('changed while it was being written');
  });
});
