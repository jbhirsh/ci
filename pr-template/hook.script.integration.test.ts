// hook.ts as a command: `enter` with event checkout, default file reads, git toplevel.

import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it, vi } from 'vitest';

// body.ts is loaded here, outside any test, so every later fresh import gets this copy. Run inside a
// test, its module-level patterns would count as that test's alone to Stryker, not body.ts's tests.
const body = await vi.importActual<typeof import('./body.ts')>('./body.ts');
vi.doMock('./body.ts', () => body);
// So is prose/check.ts, with the rules it loads.
const prose = await vi.importActual<typeof import('../prose/check.ts')>('../prose/check.ts');
vi.doMock('../prose/check.ts', () => prose);
// And commits/check.ts.
const commits = await vi.importActual<typeof import('../commits/check.ts')>('../commits/check.ts');
vi.doMock('../commits/check.ts', () => commits);

const script = fileURLToPath(new URL('./hook.ts', import.meta.url));
const bad = `${'a'.repeat(40)}\x1f\x1fD\x1fd@e.f\x1f${'A'.repeat(73)}\n\nWhy.\n\x1e`;
const { readFileSync: readFileSyncReal } = await vi.importActual<typeof import('node:fs')>('node:fs');

afterEach(() => {
  vi.doUnmock('node:fs');
  vi.doUnmock('./describe.ts');
  vi.doUnmock('node:child_process');
  vi.restoreAllMocks();
});

/** Runs the script on `event` as stdin, with `git` (as `sh`) answering as in a checkout of `feature`. */
async function runWith(event: unknown, args: string[] = []) {
  const { runAsScript } = await import('../lib/test-script.ts');
  const dir = mkdtempSync(path.join(tmpdir(), 'hook-script-'));
  const input = path.join(dir, 'event.json');
  writeFileSync(input, JSON.stringify(event));
  const errors: string[] = [];
  vi.spyOn(console, 'error').mockImplementation((line: string) => {
    errors.push(line);
  });
  const chdir = vi.spyOn(process, 'chdir').mockImplementation(() => {});
  vi.doMock('node:fs', async (original) => ({
    ...(await original<typeof import('node:fs')>()),
    readFileSync: (file: unknown, ...rest: unknown[]) =>
      (readFileSyncReal as (...a: unknown[]) => unknown)(file === 0 ? input : file, ...rest),
  }));
  vi.doMock('./describe.ts', async (original) => ({
    ...(await original<typeof import('./describe.ts')>()),
    sh: (command: string, shArgs: string[]) => {
      const key = `${command} ${shArgs.join(' ')}`;
      if (key === 'git rev-parse --abbrev-ref HEAD') return 'feature\n';
      if (key === 'git config --get remote.origin.url') return 'https://github.com/o/r.git\n';
      if (key === 'git rev-parse HEAD') return `${'a'.repeat(40)}\n`;
      if (key === 'git symbolic-ref --short refs/remotes/origin/HEAD') return 'origin/main\n';
      if (shArgs[0] === 'log') return bad;
      throw new Error(`unexpected ${key}`);
    },
  }));
  const code = await runAsScript(script, args, { PATH: process.env.PATH });
  return { code, errors, chdir };
}
const bash = (command: string, cwd?: string) => ({
  tool_name: 'Bash',
  cwd,
  tool_input: { command },
});

describe('the command line', () => {
  const root = realpathSync(mkdtempSync(path.join(tmpdir(), 'hook-repo-')));
  const repo = path.join(root, 'app');
  mkdirSync(path.join(repo, 'src'), { recursive: true });
  execFileSync('git', ['init', '-q', repo], { stdio: 'ignore' });

  it('moves into the checkout the event is in, before it checks anything', async () => {
    const out = await runWith(bash('git commit -qm x', path.join(repo, 'src')), ['--after']);
    expect(out.chdir).toHaveBeenCalledWith(repo);
    expect(out.code).toBe(2);
  });

  it('reads the file a gh api call sends as its body, and takes a missing file for no body', async () => {
    const file = path.join(root, 'body.md');
    writeFileSync(file, '## Goal\n\nOnly this.');
    const held = await runWith(bash(`gh api repos/o/r/pulls -f head=feature -F body=@${file}`, repo));
    expect(held.code).toBe(2);
    expect(held.errors.join('\n')).toMatch(/isn't in the shared shape/);
    const missing = await runWith(
      bash(`gh api repos/o/r/pulls -f head=feature -F body=@${path.join(root, 'none.md')}`, repo),
    );
    expect(missing).toMatchObject({ code: 0, errors: [] });
  });

  it('runs the preflight of a push with its own dependencies', async () => {
    const out = await runWith(bash('git push', repo));
    expect(out.errors.join('\n')).toMatch(/unexpected/);
  });
});

describe('checkoutOf', () => {
  it('asks git with no stdin and no stderr', async () => {
    const seen: unknown[] = [];
    vi.doMock('node:child_process', async (original) => ({
      ...(await original<typeof import('node:child_process')>()),
      execFileSync: (...args: unknown[]) => {
        seen.push(args[2]);
        return '/top\n';
      },
    }));
    vi.resetModules();
    const { checkoutOf } = await import('./hook.ts');
    expect(checkoutOf(JSON.stringify({ tool_input: { command: 'git push' } }))).toBe('/top');
    expect(seen).toEqual([{ encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }]);
  });
});
