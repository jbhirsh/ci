// `enter` in hook.ts: the checkout it moves into, and events that give it none.

import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { enter } from './hook.ts';

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe('enter', () => {
  const root = realpathSync(mkdtempSync(path.join(tmpdir(), 'enter-more-')));
  const repo = path.join(root, 'app');
  mkdirSync(repo, { recursive: true });
  execFileSync('git', ['init', '-q', repo], { stdio: 'ignore' });
  const event = (command: unknown, cwd?: string) => JSON.stringify({ tool_name: 'Bash', cwd, tool_input: { command } });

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
