import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { checkoutOf, enter } from './hook.ts';

describe('checkoutOf', () => {
  const root = realpathSync(mkdtempSync(path.join(tmpdir(), 'enter-')));
  const repo = path.join(root, 'app');
  mkdirSync(path.join(repo, 'src'), { recursive: true });
  execFileSync('git', ['init', '-q', repo]);
  const plain = path.join(root, 'plain');
  mkdirSync(plain);
  const event = (command: unknown, cwd?: string) => JSON.stringify({ tool_name: 'Bash', cwd, tool_input: { command } });

  it('is the repo a cd goes to, from a session that starts outside one', () => {
    expect(checkoutOf(event(`cd ${repo}/src && git push`, plain))).toBe(repo);
  });

  it('is the repo a pushing git -C names', () => {
    expect(checkoutOf(event(`git -C ${repo} push`, plain))).toBe(repo);
  });

  it("starts from the event's directory, and from the process's when it has none", () => {
    expect(checkoutOf(event('git push', repo))).toBe(repo);
    expect(checkoutOf(event('git push'))).toBe(checkoutOf(event('git push', process.cwd())));
  });

  it('is null outside a checkout, or for a command it cannot read', () => {
    expect(checkoutOf(event('git push', plain))).toBeNull();
    expect(checkoutOf(event(7, repo))).toBeNull();
    expect(checkoutOf('not json')).toBeNull();
  });

  it('leaves the process where it is when there is no checkout', () => {
    const here = process.cwd();
    const root = process.env.APP_ROOT;
    enter(event('git push', plain));
    expect(process.cwd()).toBe(here);
    expect(process.env.APP_ROOT).toBe(root);
  });
});
