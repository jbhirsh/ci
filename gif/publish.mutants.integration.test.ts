// publishFiles edges, with real git: git options, retry limit, scratch index.

import { readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Git } from './publish.ts';
import { repos } from './test-repos.ts';

// Loaded afresh for each test, or Stryker would miss changes to its constants.
let gitIn: (typeof import('./publish.ts'))['gitIn'];
let publishFiles: (typeof import('./publish.ts'))['publishFiles'];
beforeEach(async () => {
  vi.resetModules();
  ({ gitIn, publishFiles } = await import('./publish.ts'));
});

/** `git` that notes each call, and gives each push's answer from `push`. */
function watched(real: Git, push?: (n: number) => ReturnType<Git>) {
  const calls: { args: string[]; options: Parameters<Git>[1] }[] = [];
  let pushes = 0;
  const git: Git = (args, options) => {
    calls.push({ args, options });
    if (args[0] === 'push' && push) return push(++pushes);
    return real(args, options);
  };
  return { git, calls, pushes: () => calls.filter((c) => c.args[0] === 'push').length };
}

describe('publishFiles', () => {
  it('lets a failed fetch, push and ls-remote through to its own handling', () => {
    const { app, gif } = repos();
    const real = gitIn(app);
    const w = watched(real, () => ({ status: 1, stdout: '', stderr: 'denied' }));
    expect(() =>
      publishFiles(w.git, [['7/a.gif', gif]], {
        message: 'm',
        branch: 'pics',
        push: true,
        log: () => {},
      }),
    ).toThrow('denied');
    const by = (name: string) => w.calls.filter((c) => c.args[0] === name);
    expect(by('fetch')[0].options).toEqual({ allowFail: true });
    expect(by('push')[0].options).toEqual({ allowFail: true });
    expect(by('ls-remote')[0].args).toEqual(['ls-remote', 'origin', 'refs/heads/pics']);
    expect(by('ls-remote')[0].options).toEqual({ allowFail: true });
  });

  const refusing = (n: number): ReturnType<Git> => ({ status: 1, stdout: '', stderr: `no ${n}` });
  it('gives up at once on a new branch', () => {
    const { app, gif } = repos();
    const fresh = watched(gitIn(app), refusing);
    expect(() =>
      publishFiles(fresh.git, [['7/a.gif', gif]], {
        message: 'm',
        branch: 'pics',
        push: true,
        log: () => {},
      }),
    ).toThrow(/failed \(no 1\)/);
    expect(fresh.pushes()).toBe(1);
  });

  it('gives up at once on a branch that has not moved', () => {
    const { app, gif } = repos();
    const real = gitIn(app);
    publishFiles(real, [['7/a.gif', gif]], {
      message: 'm',
      branch: 'pics',
      push: true,
      log: () => {},
    });
    const existing = watched(real, refusing);
    expect(() =>
      publishFiles(existing.git, [['7/b.gif', gif]], {
        message: 'm',
        branch: 'pics',
        push: true,
        log: () => {},
      }),
    ).toThrow(/failed \(no 1\)/);
    expect(existing.pushes()).toBe(1);
  });

  it('tries three times on a branch that keeps moving, then says how the last failed', () => {
    const { app, gif, land } = repos();
    const real = gitIn(app);
    let moves = 0;
    const w = watched(real, (n) => {
      moves += 1;
      land('pics', [`x/${n}.gif`], n > 1);
      return { status: 1, stdout: '', stderr: `${'E'.repeat(100)}${'X'.repeat(400)}\n` };
    });
    const logs: string[] = [];
    expect(() =>
      publishFiles(w.git, [['7/a.gif', gif]], {
        message: 'm',
        branch: 'pics',
        push: true,
        log: (l) => logs.push(l),
      }),
    ).toThrow(new RegExp(`failed \\(X{400}\\); push it with: git push origin [0-9a-f]{40}:refs/heads/pics$`));
    expect(w.pushes()).toBe(3);
    expect(moves).toBe(3);
    expect(logs).toEqual(Array(2).fill('pr-gif: pics moved on; adding the GIFs to its new tip…'));
  });

  it("falls back on a failed push's stdout, trimmed", () => {
    const { app, gif } = repos();
    const w = watched(gitIn(app), () => ({ status: 1, stdout: '  nope \n', stderr: '' }));
    expect(() =>
      publishFiles(w.git, [['7/a.gif', gif]], {
        message: 'm',
        branch: 'pics',
        push: true,
        log: () => {},
      }),
    ).toThrow(/failed \(nope\);/);
  });

  const scratch = () => readdirSync(tmpdir()).filter((n) => n.startsWith('pr-gif-index-')).length;
  it.each([false, true])('leaves no scratch index behind (pushed: %s)', (push) => {
    const { app, gif } = repos();
    const before = scratch();
    publishFiles(gitIn(app), [['7/a.gif', gif]], { message: 'm', branch: 'pics', push, log: () => {} });
    expect(scratch()).toBe(before);
  });

  it('leaves no scratch index behind when the push fails', () => {
    const { app, gif } = repos();
    const before = scratch();
    expect(() =>
      publishFiles(watched(gitIn(app), () => ({ status: 1, stdout: '', stderr: 'x' })).git, [['7/a.gif', gif]], {
        message: 'm',
        branch: 'pics',
        push: true,
        log: () => {},
      }),
    ).toThrow();
    expect(scratch()).toBe(before);
  });
});
