// Synced hook settings (`.claude/settings.json`) must parse, hook Bash from ci clone, never block
// if missing.

import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { copyInto, NO_TIDYING } from '../lib/test-copy.ts';
import { CI_ROOT } from '../sync/manifest.ts';
import { artifactEntry, entry, settings } from './test-settings.ts';

/** A home whose user rules link to this clone, or to nothing. */
function home(linked: boolean) {
  const dir = mkdtempSync(path.join(tmpdir(), 'home-'));
  mkdirSync(path.join(dir, '.claude', 'rules'), { recursive: true });
  if (linked) {
    symlinkSync(path.join(CI_ROOT, 'claude-rules', 'CLAUDE.md'), path.join(dir, '.claude', 'rules', 'jbhirsh-ci.md'));
  }
  return dir;
}

/** What a hook's shell gets besides its HOME. */
const hookEnv = {
  PATH: process.env.PATH ?? '',
  NODE_COMPILE_CACHE: process.env.NODE_COMPILE_CACHE ?? '',
};

/** A checkout of o/r on branch `feature`. */
function checkout() {
  const dir = mkdtempSync(path.join(tmpdir(), 'checkout-'));
  copyInto(dir, 'checkout', (made) => {
    const git = (...args: string[]) => spawnSync('git', args, { cwd: made, env: { PATH: process.env.PATH ?? '' } });
    git('init', '-q', '--template=', '-b', 'feature');
    git('remote', 'add', 'origin', 'https://github.com/o/r.git');
    git(...NO_TIDYING, '-c', 'user.name=D', '-c', 'user.email=d@e.f', 'commit', '-q', '--allow-empty', '-m', 'x');
  });
  return dir;
}

/** Runs the hook's command as Claude Code would, with `command` as the Bash call. */
function hook(command: string, { linked = true } = {}) {
  const input = JSON.stringify({ tool_name: 'Bash', tool_input: { command } });
  return spawnSync('bash', ['-c', entry.hooks[0].command], {
    input,
    cwd: checkout(),
    encoding: 'utf8',
    env: { ...hookEnv, HOME: home(linked) },
  });
}

describe('the hook settings', () => {
  /** The gate hook's run as a session with this home publishes a page. */
  const gate = (HOME: string) =>
    spawnSync('bash', ['-c', artifactEntry.hooks[0].command], {
      input: JSON.stringify({ tool_name: 'Artifact', tool_input: { file_path: '/none.html' } }),
      encoding: 'utf8',
      env: { ...hookEnv, HOME },
    });

  it('runs the gate from the ci clone the user rules link to', () => {
    expect(gate(home(true)).status).toBe(0);
  });

  it('holds the publish when the gate is not installed, rather than let every page through unlinted', () => {
    const missing = gate(home(false));
    expect(missing.status).toBe(2);
    expect(missing.stderr).toContain('layout lint gate is not installed');
  });

  it('holds the publish when the clone has no gate hook', () => {
    const empty = mkdtempSync(path.join(tmpdir(), 'clone-'));
    mkdirSync(path.join(empty, 'claude-rules'));
    writeFileSync(path.join(empty, 'claude-rules', 'CLAUDE.md'), '');
    const bare = mkdtempSync(path.join(tmpdir(), 'home-'));
    mkdirSync(path.join(bare, '.claude', 'rules'), { recursive: true });
    symlinkSync(path.join(empty, 'claude-rules', 'CLAUDE.md'), path.join(bare, '.claude', 'rules', 'jbhirsh-ci.md'));
    const noHook = gate(bare);
    expect(noHook.status).toBe(2);
    expect(noHook.stderr).toContain('gate hook is missing');
  });

  it('runs the ci clone the user rules link to: a bad description is blocked', () => {
    const blocked = hook("gh api repos/o/r/pulls -f head=feature -f body='Only this'");
    expect(blocked.status).toBe(2);
    expect(blocked.stderr).toContain('add the heading `## Changes`');
  });

  it('lets any other command pass', () => {
    expect(hook('ls').status).toBe(0);
  });

  it("allows everything when the user rules aren't linked to a clone", () => {
    const out = hook("gh api repos/o/r/pulls -f head=feature -f body='Only this'", {
      linked: false,
    });
    expect(out.status).toBe(0);
    expect(out.stderr).toBe('');
  });
});

describe('the feature path hooks', () => {
  const stop = (settings.hooks as unknown as { Stop: { hooks: { command: string }[] }[] }).Stop;

  it('runs the Stop hook from the same clone, quietly when it is not linked', () => {
    expect(stop[0].hooks[0].command).toMatch(/flow-hook\.ts.*--stop$/);
    const run = spawnSync('bash', ['-c', stop[0].hooks[0].command], {
      env: { PATH: process.env.PATH ?? '', HOME: home(false) },
      input: '{}',
    });
    expect(run.status).toBe(0);
  });
});
