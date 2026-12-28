import { describe, expect, it, vi } from 'vitest';
import { BRANCH_VERCEL_JSON, gitIn, publishFiles } from './publish.ts';
import type { Git } from './publish.ts';
import { repos } from './test-repos.ts';

describe('gitIn', () => {
  it('runs git in the checkout, and throws on a failure unless allowed to', () => {
    const { app } = repos();
    const git = gitIn(app);
    expect(git(['rev-parse', '--is-inside-work-tree']).stdout.trim()).toBe('true');
    expect(git(['rev-parse', 'nope'], { allowFail: true }).status).not.toBe(0);
    expect(() => git(['rev-parse', 'nope'])).toThrow('git rev-parse failed');
  });
});

describe('publishFiles', () => {
  it('starts a branch origin lacks, with deploys off, and pushes it', () => {
    const { app, origin, gif, raw } = repos();
    const log = vi.fn();
    const sha = publishFiles(gitIn(app), [['7/flow-after.gif', gif]], {
      message: 'Add GIFs',
      branch: 'screenshots',
      push: true,
      log,
    });
    expect(raw('-C', origin, 'rev-parse', 'refs/heads/screenshots')).toBe(sha);
    expect(raw('-C', origin, 'ls-tree', '-r', '--name-only', sha).split('\n')).toEqual([
      '7/flow-after.gif',
      'vercel.json',
    ]);
    expect(raw('-C', origin, 'show', `${sha}:vercel.json`)).toBe(BRANCH_VERCEL_JSON.trim());
    expect(raw('-C', origin, 'log', '--format=%s', sha)).toBe('Add GIFs');
    expect(log).toHaveBeenCalledWith(`pr-gif: pushed ${sha.slice(0, 7)} to screenshots`);
    // The checkout's own index and branch are never touched.
    expect(raw('-C', app, 'status', '--porcelain')).toBe('');
  });

  it('adds to the tip of a branch origin has, keeping what is there', () => {
    const { app, origin, gif, raw, land } = repos();
    land('screenshots', ['7/a.gif', 'vercel.json']);
    const first = raw('-C', origin, 'rev-parse', 'refs/heads/screenshots');
    const second = publishFiles(gitIn(app), [['8/b.gif', gif]], {
      message: 'two',
      branch: 'screenshots',
      push: true,
      log: () => {},
    });
    expect(raw('-C', origin, 'rev-parse', `${second}^`)).toBe(first);
    expect(raw('-C', origin, 'ls-tree', '-r', '--name-only', second).split('\n')).toEqual([
      '7/a.gif',
      '8/b.gif',
      'vercel.json',
    ]);
  });

  it('commits without pushing when asked, saying how to push it', () => {
    const { app, origin, gif, raw } = repos();
    const log = vi.fn();
    const sha = publishFiles(gitIn(app), [['7/a.gif', gif]], {
      message: 'one',
      branch: 'screenshots',
      push: false,
      log,
    });
    expect(raw('-C', app, 'cat-file', '-t', sha)).toBe('commit');
    expect(() => raw('-C', origin, 'rev-parse', '--verify', '-q', 'refs/heads/screenshots')).toThrow();
    expect(log).toHaveBeenCalledWith(
      `pr-gif: committed ${sha} but didn't push it: git push origin ${sha}:refs/heads/screenshots`,
    );
  });

  it('tries again on the new tip when the branch moved on', () => {
    const { app, gif, land } = repos();
    const real = gitIn(app);
    let refusals = 0;
    const racing: Git = (args, options) => {
      if (args[0] === 'push' && refusals < 1) {
        refusals += 1;
        // Someone else's push lands first.
        land('pics', ['x/other.gif', 'vercel.json']);
        return { status: 1, stdout: '', stderr: 'rejected (fetch first)' };
      }
      return real(args, options);
    };
    const log = vi.fn();
    const sha = publishFiles(racing, [['7/a.gif', gif]], {
      message: 'mine',
      branch: 'pics',
      push: true,
      log,
    });
    expect(log).toHaveBeenCalledWith('pr-gif: pics moved on; adding the GIFs to its new tip…');
    expect(real(['ls-tree', '-r', '--name-only', sha]).stdout.trim().split('\n')).toEqual([
      '7/a.gif',
      'vercel.json',
      'x/other.gif',
    ]);
  });

  it('gives up on a push refused, saying how to push', () => {
    const { app, gif } = repos();
    const real = gitIn(app);
    const refusing: Git = (args, options) =>
      args[0] === 'push' ? { status: 1, stdout: '', stderr: 'denied' } : real(args, options);
    expect(() =>
      publishFiles(refusing, [['7/b.gif', gif]], {
        message: 'x',
        branch: 'pics',
        push: true,
        log: () => {},
      }),
    ).toThrow(/pushing [0-9a-f]+ to pics failed \(denied\); push it with: git push origin [0-9a-f]+:refs\/heads\/pics/);
  });
});
