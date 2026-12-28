// hook.ts run as Claude Code runs it, in a checkout.

import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it, vi } from 'vitest';
import './hook.ts';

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

describe('hook.ts as a command', () => {
  const script = fileURLToPath(new URL('./hook.ts', import.meta.url));
  const bad = `${'a'.repeat(40)}\x1f\x1fD\x1fd@e.f\x1f${'A'.repeat(73)}\n\nWhy.\n\x1e`;

  /** Runs the script with `event` on stdin, and `git` answering as in a checkout of branch `feature`. */
  async function runWith(event: unknown, args: string[]) {
    const { runAsScript } = await import('../lib/test-script.ts');
    const dir = mkdtempSync(path.join(tmpdir(), 'hook-'));
    const input = path.join(dir, 'event.json');
    writeFileSync(input, JSON.stringify(event));
    const errors: string[] = [];
    const spy = vi.spyOn(console, 'error').mockImplementation((line: string) => {
      errors.push(line);
    });
    // `enter` moves the process into the command's checkout; a worker (Stryker's pool) can't chdir.
    const chdir = vi.spyOn(process, 'chdir').mockImplementation(() => {});
    vi.doMock('node:fs', async (original) => ({
      ...(await original<typeof import('node:fs')>()),
      readFileSync: (file: unknown, ...rest: unknown[]) =>
        (readFileSyncReal as (...a: unknown[]) => unknown)(file === 0 ? input : file, ...rest),
    }));
    vi.doMock('./describe.ts', async (original) => ({
      ...(await original<typeof import('./describe.ts')>()),
      sh: (command: string, args: string[]) => {
        const key = `${command} ${args.join(' ')}`;
        if (key === 'git rev-parse --abbrev-ref HEAD') return 'feature\n';
        if (key === 'git symbolic-ref --short refs/remotes/origin/HEAD') return 'origin/main\n';
        if (args[0] === 'log') return bad;
        throw new Error(`unexpected ${key}`);
      },
    }));
    try {
      return { code: await runAsScript(script, args, {}), errors };
    } finally {
      vi.doUnmock('node:fs');
      vi.doUnmock('./describe.ts');
      spy.mockRestore();
      chdir.mockRestore();
    }
  }
  const bash = (command: string) => ({ tool_name: 'Bash', tool_input: { command } });

  it('says nothing and exits 0 for what it has nothing to say about', async () => {
    expect(await runWith({ tool_name: 'Read', tool_input: {} }, [])).toEqual({
      code: 0,
      errors: [],
    });
    expect(await runWith({ tool_name: 'Read', tool_input: {} }, ['--after'])).toEqual({
      code: 0,
      errors: [],
    });
  });

  it('prints a block on stderr and exits 2', async () => {
    const held = await runWith(bash('git commit -qm x && git push'), []);
    expect(held.code).toBe(2);
    expect(held.errors).toHaveLength(1);
    expect(held.errors[0]).toMatch(/^Preflight: this command changes HEAD and pushes in one go/);
  });

  it('with --after, checks the commits just written', async () => {
    const after = await runWith(bash('git commit -qm x'), ['--after']);
    expect(after.code).toBe(2);
    expect(after.errors).toHaveLength(1);
    expect(after.errors[0]).toMatch(/^Commit messages: CI would fail these commits/);
    // Without --after, the same command is no push and no call: nothing to say.
    expect(await runWith(bash('git commit -qm x'), [])).toEqual({ code: 0, errors: [] });
  });
});

const { readFileSync: readFileSyncReal } = await vi.importActual<typeof import('node:fs')>('node:fs');
