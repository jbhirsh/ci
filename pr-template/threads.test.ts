import { vi } from 'vitest';
import { runAsScript } from '../lib/test-script.ts';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { blockMessage, cli, openThreads } from './threads.ts';
import { readyCall, verdict } from './hook.ts';
import type { Api } from '../lib/comment.ts';
import type { Deps } from './hook.ts';

const THREADS = [
  { resolved: true, outdated: false, path: 'a.ts', line: 1, comment_ids: [1] },
  { resolved: false, outdated: true, path: 'b.ts', line: null, comment_ids: [2, 3] },
];

function fake(calls: string[] = [], threads: unknown = THREADS): Api {
  return (method, route, body) => {
    calls.push(`${method} ${route} ${body ? JSON.stringify(body) : ''}`.trim());
    if (route.endsWith('/ccr/review_threads')) return threads;
    if (route === 'repos/o/r/pulls/comments/2') {
      return {
        user: { login: 'github-actions[bot]' },
        body: 'Fix  this\nnow',
      };
    }
    return null;
  };
}

describe('openThreads', () => {
  it('keeps only the unresolved ones, outdated included', () => {
    expect(openThreads(fake(), 'o/r', 7)).toEqual([
      { path: 'b.ts', line: null, outdated: true, commentIds: [2, 3] },
    ]);
  });
  it('reads a null answer as none', () => {
    expect(openThreads(fake([], null), 'o/r', 7)).toEqual([]);
  });
});

describe('cli', () => {
  it('lists the open threads with author and opening words', () => {
    expect(cli(['list', 'o/r', '7'], fake())).toBe(
      '2  b.ts (outdated)  github-actions[bot]: Fix this now',
    );
  });
  it('says when none is open', () => {
    expect(cli(['list', 'o/r', '7'], fake([], []))).toBe('No open review threads on o/r#7.');
  });
  it('replies, then resolves each id', () => {
    const calls: string[] = [];
    cli(['reply', 'o/r', '7', '2', 'Fixed', 'in abc'], fake(calls));
    cli(['resolve', 'o/r', '7', '2', '5'], fake(calls));
    expect(calls).toEqual([
      'POST repos/o/r/pulls/7/comments/2/replies {"body":"Fixed in abc"}',
      'POST repos/o/r/pulls/7/ccr/comments/2/resolve',
      'POST repos/o/r/pulls/7/ccr/comments/5/resolve',
    ]);
  });
  it('refuses a malformed command', () => {
    expect(() => cli(['list', 'nope', '7'], fake())).toThrow(/usage/);
    expect(() => cli(['reply', 'o/r', '7', 'x'], fake())).toThrow(/usage/);
    expect(() => cli(['resolve', 'o/r', '7'], fake())).toThrow(/usage/);
    expect(() => cli(['frob', 'o/r', '7'], fake())).toThrow(/usage/);
  });
});

describe('blockMessage', () => {
  it('names each thread and how to resolve it', () => {
    const text = blockMessage('o/r', 7, openThreads(fake(), 'o/r', 7), '/ci');
    expect(text).toContain('b.ts (outdated) — https://github.com/o/r/pull/7#discussion_r2');
    expect(text).toContain('node /ci/pr-template/threads.ts resolve o/r 7');
  });
});

describe('the ready-for-review gate', () => {
  const deps = (threads: unknown, fail = false, repo = 'o/r'): Deps => ({
    sh: (command, args) => {
      if (`${command} ${args.join(' ')}` === 'git config --get remote.origin.url') {
        return `https://github.com/${repo}.git\n`;
      }
      throw new Error('unexpected');
    },
    api: (_m, route) => {
      if (fail) throw new Error('HTTP 500');
      if (route.endsWith('/ccr/review_threads')) return threads;
      throw new Error(`unexpected ${route}`);
    },
    read: () => null,
  });
  const ready = 'gh api -X POST repos/o/r/pulls/7/ccr/ready_for_review';

  it('recognises the call', () => {
    expect(readyCall(ready)).toEqual({ repo: 'o/r', number: 7 });
    expect(readyCall('gh api /repos/o/r/pulls/7/ccr/ready_for_review?x=1')).toEqual({
      repo: 'o/r',
      number: 7,
    });
    expect(readyCall('gh api repos/o/r/pulls/7/ccr/review_threads')).toBeNull();
    expect(readyCall('echo repos/o/r/pulls/7/ccr/ready_for_review')).toBeNull();
  });
  it('blocks while a thread is open', () => {
    expect(verdict(ready, deps(THREADS))).toContain('1 unresolved review thread');
  });
  it('allows when none is open, for another repo, or when GitHub fails', () => {
    expect(verdict(ready, deps([THREADS[0]]))).toBeNull();
    expect(verdict(ready, deps(THREADS, false, 'o/other'))).toBeNull();
    expect(verdict(ready, deps(THREADS, true))).toBeNull();
  });
});

describe('readyCall (property)', () => {
  it('never throws, and finds a ready call only in a gh api command', () => {
    fc.assert(
      fc.property(fc.string(), (text) => {
        const found = readyCall(text);
        if (found !== null) expect(text).toContain('ready_for_review');
      }),
    );
  });
});

describe('cli arguments', () => {
  it('refuses a mistyped id instead of dropping it', () => {
    expect(() => cli(['resolve', 'o/r', '7', '12x'], fake())).toThrow(/not a comment id/);
    expect(() => cli(['list', 'o/r', ''], fake())).toThrow(/usage/);
  });
});

describe('arguments and output, exactly', () => {
  const quiet = () => fake([], []);
  it('takes a repo as owner/name and a PR as digits only', () => {
    for (const repo of ['o/r', 'my-o.1/re_po.x'])
      expect(cli(['list', repo, '7'], quiet())).toMatch(/^No open/);
    for (const repo of ['o', 'o/r/x', 'o r/x', '/r', 'o/', 'x o/r', 'o/r x']) {
      expect(() => cli(['list', repo, '7'], quiet())).toThrow(/usage/);
    }
    for (const pr of ['7x', 'x7', '-7', '7.5', ' 7']) {
      expect(() => cli(['list', 'o/r', pr], quiet())).toThrow(/usage/);
    }
  });
  it('takes comment ids as digits only, and names the whole list it refused', () => {
    expect(() => cli(['resolve', 'o/r', '7', '10', 'x2'], quiet())).toThrow(
      'not a comment id: 10 x2',
    );
    expect(() => cli(['reply', 'o/r', '7', 'x2', 'hi'], quiet())).toThrow(/usage/);
    expect(() => cli(['reply', 'o/r', '7', '2x', 'hi'], quiet())).toThrow(/usage/);
    expect(() => cli(['reply', 'o/r', '7', '2'], quiet())).toThrow(/usage/);
    expect(cli(['resolve', 'o/r', '7', '2'], quiet())).toBe('Resolved 1 thread(s).');
    expect(cli(['resolve', 'o/r', '123', '4567', '89'], quiet())).toBe('Resolved 2 thread(s).');
    expect(() => cli(['frob', 'o/r', '7', '2'], quiet())).toThrow(/usage/);
    expect(cli(['reply', 'o/r', '7', '2', 'hi'], quiet())).toBe('Replied on thread 2.');
    expect(cli(['reply', 'o/r', '7', '4567', 'hi'], quiet())).toBe('Replied on thread 4567.');
  });
  it('shows a line number, a missing author and at most 300 characters of the opening comment', () => {
    const threads = [
      { resolved: false, outdated: false, path: 'a.ts', line: 12, comment_ids: [9] },
    ];
    const api: Api = (_m, route) =>
      route.endsWith('/ccr/review_threads') ? threads : { body: `  ${'x'.repeat(400)}  ` };
    expect(cli(['list', 'o/r', '7'], api)).toBe(`9  a.ts:12  ?: ${'x'.repeat(300)}`);
    const bare = [{ resolved: false, outdated: false, path: null, line: null, comment_ids: [9] }];
    const api2: Api = (_m, route) => (route.endsWith('/ccr/review_threads') ? bare : {});
    expect(cli(['list', 'o/r', '7'], api2)).toBe('9    ?: ');
    expect(
      blockMessage('o/r', 7, [{ path: null, line: 3, outdated: false, commentIds: [4] }], '/c'),
    ).toContain('the PR:3 — https://github.com/o/r/pull/7#discussion_r4');
  });
});

describe('threads.ts as a script', () => {
  it('prints a usage message and exits 1, in process', async () => {
    const file = path.join(path.dirname(fileURLToPath(import.meta.url)), 'threads.ts');
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      expect(await runAsScript(file, ['frob', 'o/r', '7'], {})).toBe(1);
      expect(error).toHaveBeenCalledWith(
        'usage: threads.ts list|reply|resolve <owner/name> <pr> …',
      );
      error.mockClear();
      expect(await runAsScript(file, ['frob', 'o/r', '7'], {})).toBe(1);
    } finally {
      error.mockRestore();
    }
  });
  it('prints a usage message and exits 1 under node itself', () => {
    const file = path.join(path.dirname(fileURLToPath(import.meta.url)), 'threads.ts');
    const run = spawnSync(process.execPath, [file, 'frob', 'o/r', '7'], { encoding: 'utf8' });
    expect(run.status).toBe(1);
    expect(run.stderr).toContain('usage: threads.ts');
  });
});

describe('readyCall, exactly', () => {
  const route = 'repos/o/r/pulls/123/ccr/ready_for_review';
  it('takes only a gh api command for a PR number and a repo', () => {
    expect(readyCall(`gh api -X POST ${route}`)).toEqual({ repo: 'o/r', number: 123 });
    expect(readyCall(`gh api -X POST ${route}/`)).toEqual({ repo: 'o/r', number: 123 });
    expect(readyCall(`gh api /${route}?a=b`)).toEqual({ repo: 'o/r', number: 123 });
    expect(readyCall(`gh pr ready 1 ${route}`)).toBeNull();
    expect(readyCall(`git api ${route}`)).toBeNull();
    expect(readyCall(`gh api x${route}`)).toBeNull();
    expect(readyCall(`gh api ${route}x`)).toBeNull();
    expect(readyCall('gh api repos/o/pulls/1/ccr/ready_for_review')).toBeNull();
    expect(readyCall('gh api repos/o/r/pulls/x/ccr/ready_for_review')).toBeNull();
    expect(readyCall('gh api repos/o/r/pulls/1/ready_for_review')).toBeNull();
    expect(readyCall('')).toBeNull();
  });
  it('compares the repo without case, and still checks the rest of the command line', () => {
    const base = {
      sh: (command: string, args: string[]) => {
        const key = `${command} ${args.join(' ')}`;
        if (key === 'git config --get remote.origin.url') return 'https://github.com/o/r.git\n';
        if (key === 'git rev-parse --abbrev-ref HEAD') return 'feature\n';
        if (key === 'git rev-parse HEAD') return `${'a'.repeat(40)}\n`;
        if (key.startsWith('git merge-base --is-ancestor')) return '';
        throw new Error(`unexpected ${key}`);
      },
      api: (_m: string, r: string) => {
        if (r.endsWith('/ccr/review_threads')) return [];
        if (r === 'repos/o/r/pulls/7') return { head: { ref: 'feature', sha: 'b'.repeat(40) } };
        throw new Error(`unexpected ${r}`);
      },
      read: () => null,
    };
    const ready = 'gh api -X POST repos/o/r/pulls/7/ccr/ready_for_review';
    expect(verdict(ready, base)).toBeNull();
    const chained = `${ready} && gh api -X PATCH repos/o/r/pulls/7 -f body=Only`;
    expect(verdict(chained, base)).toContain("isn't in the shared shape");
    const open = { ...base, api: () => THREADS };
    expect(verdict(ready.replace('o/r', 'O/R'), open)).toContain('unresolved review thread');
  });
});
