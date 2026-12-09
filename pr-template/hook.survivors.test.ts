// Cases of hook.ts that the other test files leave open: how a chain of commands splits, what a
// `cd` and a `git -C` do to the directory, which `git` options come before a verb, and what
// `enter` does with the checkout it finds.

import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  afterCommit,
  apiCall,
  enter,
  pushing,
  pushOf,
  readyCall,
  split,
  verdict,
  workDir,
} from './hook.ts';
import type { Deps } from './hook.ts';

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

const checkout = (branch = 'feature'): Deps => ({
  sh: (command, args) => {
    const key = `${command} ${args.join(' ')}`;
    if (key === 'git rev-parse --abbrev-ref HEAD') return `${branch}\n`;
    if (key === 'git config --get remote.origin.url') return 'https://github.com/o/r.git\n';
    if (key === 'git rev-parse HEAD') return `${'a'.repeat(40)}\n`;
    throw new Error(`unexpected ${key}`);
  },
  api: () => {
    throw new Error('no api');
  },
  read: () => null,
});

describe('split', () => {
  it.each([
    ['a && b', ['a', 'b']],
    ['a&&b', ['a', 'b']],
    ['a || b', ['a', 'b']],
    ['a||b', ['a', 'b']],
    ['a |b', ['a', 'b']],
    ['a|b', ['a', 'b']],
    ['a & b', ['a & b']],
  ])('splits %j into %j', (command, commands) => {
    expect(split(command).commands).toEqual(commands);
  });
});

describe('a gh api body read from a file or the input', () => {
  const read = (file: string) => (file === 'in.json' ? '{"body":"x"}' : null);
  it('reads the body of --input, and nothing when there is none', () => {
    expect(apiCall('gh api repos/o/r/pulls --input in.json', null, read)?.body).toBe('x');
    expect(apiCall('gh api repos/o/r/pulls --input missing.json', null, read)?.body).toBeNull();
    expect(apiCall('gh api repos/o/r/pulls --input -', null, read)?.body).toBeNull();
    expect(apiCall('gh api repos/o/r/pulls --input -', 'null', read)?.body).toBeNull();
    expect(apiCall('gh api repos/o/r/pulls --input -', '{"body":3}', read)?.body).toBeNull();
    expect(apiCall('gh api repos/o/r/pulls --input -', '{"body":"y"}', read)?.body).toBe('y');
  });
  it('reads the route up to a query', () => {
    expect(apiCall('gh api repos/o/r/pulls?x=1 -f a=b', null, read)?.kind).toBe('create');
  });
});

describe('readyCall', () => {
  it('reads the call whatever words come before the route', () => {
    expect(readyCall('gh api -X POST repos/o/r/pulls/3/ccr/ready_for_review')).toEqual({
      repo: 'o/r',
      number: 3,
    });
    expect(readyCall('gh api repos/o/r/pulls/3')).toBeNull();
    expect(readyCall('echo repos/o/r/pulls/3/ccr/ready_for_review')).toBeNull();
  });
});

describe('verdict over a chain', () => {
  it('goes on to the next command after a ready call it has nothing against', () => {
    const bad = `gh api repos/o/r/pulls -f head=feature -f body='## Goal\n\nOnly this.'`;
    expect(
      verdict(`gh api -X POST repos/other/x/pulls/3/ccr/ready_for_review && ${bad}`, checkout()),
    ).toMatch(/isn't in the shared shape/);
  });
});

describe('pushOf', () => {
  it('sends the checked-out branch for a push with only a remote, and for HEAD', () => {
    expect(pushOf('git push origin')).toEqual({ branch: '', remote: 'origin' });
    expect(pushOf('git push origin HEAD')).toEqual({ branch: '', remote: 'origin' });
    expect(pushOf('git push origin HEAD:main')).toEqual({ branch: '', remote: 'origin' });
  });
  it('is null for a push written after another git command', () => {
    expect(pushOf('git status push')).toBeNull();
    expect(pushOf('git log push origin x')).toBeNull();
    expect(pushOf('git -c a=b push origin x')).toEqual({ branch: 'x', remote: 'origin' });
  });
  it('does not take the other options of a push for the branch', () => {
    expect(pushing('git push --delete origin x', checkout('x'))).toBeNull();
  });
});

describe('workDir', () => {
  it.each(['git -c push -C', 'git -C'])(
    'stays where it is for %j, which names no directory',
    (command) => {
      expect(workDir(command, '/home/user')).toBe('/home/user');
    },
  );
  it('takes -C only from a git command', () => {
    expect(workDir('foo -C sift git commit', '/home/user')).toBe('/home/user');
    expect(workDir('foo -C sift git push', '/home/user')).toBe('/home/user');
  });
  it('does not take an option of cd for a directory', () => {
    expect(workDir('cd -P sub && git push', '/home/user')).toBe('/home/user');
    expect(workDir('cd -L && git push', '/home/user')).toBe('/home/user');
  });
  it('follows ~ to the home directory only when it is the whole first part', () => {
    vi.stubEnv('HOME', '/home/me');
    expect(workDir('cd ~ && git push', '/x')).toBe('/home/me');
    expect(workDir('cd ~/ci && git push', '/x')).toBe('/home/me/ci');
    expect(workDir('cd ~other && git push', '/x')).toBe('/x/~other');
    expect(workDir('cd sub/~ && git push', '/x')).toBe('/x/sub/~');
    expect(workDir('cd a~/b && git push', '/x')).toBe('/x/a~/b');
  });
  it('leaves ~ as it is when there is no home directory', () => {
    vi.stubEnv('HOME', undefined);
    expect(workDir('cd ~ && git push', '/x')).toBe('/x/~');
  });
});

describe('git options before a verb that writes commits', () => {
  const moves = (command: string) => pushing(`${command} && git push`, checkout())?.moves;
  it.each([
    'git  commit -qm x',
    'git --no-pager commit -qm x',
    'git --no-pager  commit -qm x',
    'git -p commit -qm x',
    'git -C dir commit -qm x',
    'git -C  dir  commit -qm x',
    'git -c a=b commit -qm x',
    'git -c  a=b  commit -qm x',
    'git -q -p --no-pager commit -qm x',
  ])('%s moves HEAD', (command) => {
    expect(moves(command)).toBe(true);
  });
  it('does not take the value of -C for the verb', () => {
    expect(moves('git -C commit')).toBe(false);
    expect(moves('git -c commit')).toBe(false);
  });

  const writes = (command: string) => {
    const sh = vi.fn(checkout().sh);
    afterCommit(JSON.stringify({ tool_name: 'Bash', tool_input: { command } }), {
      ...checkout(),
      sh,
    });
    return sh.mock.calls.length > 0;
  };
  it.each([
    'git  commit -qm x',
    'git --no-pager commit -qm x',
    'git --no-pager  commit -qm x',
    'git -p commit -qm x',
    'git -C dir commit -qm x',
    'git -C  dir  commit -qm x',
    'git -c  a=b  commit -qm x',
  ])('%s writes commits', (command) => {
    expect(writes(command)).toBe(true);
  });
  it('does not take the value of -C for the verb of a write', () => {
    expect(writes('git -C commit')).toBe(false);
    expect(writes('git -c commit')).toBe(false);
  });
});

describe('enter', () => {
  const root = realpathSync(mkdtempSync(path.join(tmpdir(), 'enter-more-')));
  const repo = path.join(root, 'app');
  mkdirSync(repo, { recursive: true });
  execFileSync('git', ['init', '-q', repo], { stdio: 'ignore' });
  const event = (command: unknown, cwd?: string) =>
    JSON.stringify({ tool_name: 'Bash', cwd, tool_input: { command } });

  it('moves into the checkout and says where the app is', () => {
    const chdir = vi.spyOn(process, 'chdir').mockImplementation(() => {});
    vi.stubEnv('APP_ROOT', 'before');
    enter(event('git push', repo));
    expect(chdir).toHaveBeenCalledTimes(1);
    expect(chdir).toHaveBeenCalledWith(repo);
    expect(process.env.APP_ROOT).toBe(repo);
  });

  it('is null for an event with no command, or no input', () => {
    const chdir = vi.spyOn(process, 'chdir').mockImplementation(() => {});
    enter(event(undefined, repo));
    enter(JSON.stringify({ tool_name: 'Bash', cwd: repo }));
    expect(chdir).not.toHaveBeenCalled();
  });
});
