// Synced hook settings (`.claude/settings.json`) must parse, hook Bash from ci clone, never block
// if missing.

import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { CI_ROOT, loadManifest } from '../sync/manifest.ts';

const SOURCE = 'sync/claude/settings.json';
const text = (file: string) => readFileSync(path.join(CI_ROOT, file), 'utf8');
const settings = JSON.parse(text(SOURCE)) as {
  hooks: {
    PreToolUse: { matcher: string; hooks: { type: string; command: string }[] }[];
    PostToolUse: { matcher: string; hooks: { type: string; command: string }[] }[];
  };
};
const [entry, artifactEntry] = settings.hooks.PreToolUse;

/** A home whose user rules link to this clone, or to nothing. */
function home(linked: boolean) {
  const dir = mkdtempSync(path.join(tmpdir(), 'home-'));
  mkdirSync(path.join(dir, '.claude', 'rules'), { recursive: true });
  if (linked) {
    symlinkSync(path.join(CI_ROOT, 'claude-rules', 'CLAUDE.md'), path.join(dir, '.claude', 'rules', 'jbhirsh-ci.md'));
  }
  return dir;
}

/** A checkout of o/r on branch `feature`. */
function checkout() {
  const dir = mkdtempSync(path.join(tmpdir(), 'checkout-'));
  const git = (...args: string[]) => spawnSync('git', args, { cwd: dir, env: { PATH: process.env.PATH ?? '' } });
  git('init', '-q', '-b', 'feature');
  git('remote', 'add', 'origin', 'https://github.com/o/r.git');
  git('-c', 'user.name=D', '-c', 'user.email=d@e.f', 'commit', '-q', '--allow-empty', '-m', 'x');
  return dir;
}

/** Runs the hook's command as Claude Code would, with `command` as the Bash call. */
function hook(command: string, { linked = true } = {}) {
  const input = JSON.stringify({ tool_name: 'Bash', tool_input: { command } });
  return spawnSync('bash', ['-c', entry.hooks[0].command], {
    input,
    cwd: checkout(),
    encoding: 'utf8',
    env: { PATH: process.env.PATH ?? '', HOME: home(linked) },
  });
}

describe('the hook settings', () => {
  it('also runs the hook after Bash with --after, for the commit messages', () => {
    const [post] = settings.hooks.PostToolUse;
    expect(post.matcher).toBe('Bash');
    expect(post.hooks[0].command).toBe(entry.hooks[0].command.replace(/ --budget \d+$/, ' --after'));
  });

  it('gives the preflight longer than lint takes, inside the hook timeout', () => {
    const { command, timeout } = entry.hooks[0] as { command: string; timeout?: number };
    const budget = Number(/ --budget (\d+)$/.exec(command)?.[1]);
    expect(budget).toBeGreaterThanOrEqual(120);
    expect(timeout).toBeGreaterThan(budget + 20);
  });

  it('hooks Bash with one command, and the file is the same here and in the sync', () => {
    expect(settings.hooks.PreToolUse).toHaveLength(2);
    expect(entry.matcher).toBe('Bash');
    expect(entry.hooks).toHaveLength(2);
    expect(entry.hooks[1].command).toContain('claude-rules/flow-hook.ts');
    expect(entry.hooks[0].type).toBe('command');
    expect(text('.claude/settings.json')).toBe(text(SOURCE));
  });

  it('holds an Artifact publish of a review page with the layout lint gate hook', () => {
    const matches = (tool: string) => new RegExp(`^(?:${artifactEntry.matcher})$`).test(tool);
    expect(matches('Artifact')).toBe(true);
    expect(matches('mcp__claude-artifacts__publish_files')).toBe(true);
    expect(matches('mcp__claude-artifacts__publish_version')).toBe(true);
    expect(matches('mcp__claude-artifacts__edit_version')).toBe(true);
    expect(matches('mcp__claude-artifacts__read_file')).toBe(false);
    expect(matches('Bash')).toBe(false);
    expect(artifactEntry.hooks).toHaveLength(1);
    expect(artifactEntry.hooks[0].command).toContain('visual-review/layout-lint/gate-hook.ts');
    const input = JSON.stringify({
      tool_name: 'Artifact',
      tool_input: { file_path: '/none.html' },
    });
    const run = (linked: boolean) =>
      spawnSync('bash', ['-c', artifactEntry.hooks[0].command], {
        input,
        encoding: 'utf8',
        env: { PATH: process.env.PATH ?? '', HOME: home(linked) },
      });
    expect(run(true).status).toBe(0);
    // a gate that isn't installed says so and holds the publish, rather than letting every page through unlinted
    const missing = run(false);
    expect(missing.status).toBe(2);
    expect(missing.stderr).toContain('layout lint gate is not installed');
    const empty = mkdtempSync(path.join(tmpdir(), 'clone-'));
    mkdirSync(path.join(empty, 'claude-rules'));
    writeFileSync(path.join(empty, 'claude-rules', 'CLAUDE.md'), '');
    const bare = mkdtempSync(path.join(tmpdir(), 'home-'));
    mkdirSync(path.join(bare, '.claude', 'rules'), { recursive: true });
    symlinkSync(path.join(empty, 'claude-rules', 'CLAUDE.md'), path.join(bare, '.claude', 'rules', 'jbhirsh-ci.md'));
    const noHook = spawnSync('bash', ['-c', artifactEntry.hooks[0].command], {
      input,
      encoding: 'utf8',
      env: { PATH: process.env.PATH ?? '', HOME: bare },
    });
    expect(noHook.status).toBe(2);
    expect(noHook.stderr).toContain('gate hook is missing');
  });

  it('is synced into every app, byte for byte', () => {
    const synced = loadManifest().files.find((f) => f.path === '.claude/settings.json');
    expect(synced?.source).toBe(SOURCE);
    expect(synced?.apps).toEqual(['BoardGames', 'fog-and-frontier', 'sift']);
    expect(synced?.variants).toEqual({});
  });

  it('runs the ci clone the user rules link to: a bad description is blocked, anything else passes', () => {
    const blocked = hook("gh api repos/o/r/pulls -f head=feature -f body='Only this'");
    expect(blocked.status).toBe(2);
    expect(blocked.stderr).toContain('add the heading `## Changes`');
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
