// Synced hook settings (`.claude/settings.json`) must parse, hook Bash from ci clone, never block
// if missing.

import { describe, expect, it } from 'vitest';
import { loadManifest } from '../sync/manifest.ts';
import { SOURCE, artifactEntry, entry, settings, text } from './test-settings.ts';

describe('the hook settings', () => {
  it('also runs the hook after Bash with --after, for the commit messages', () => {
    const [post] = settings.hooks.PostToolUse;
    expect(post.matcher).toBe('Bash');
    expect(post.hooks[0].command).toBe(`${entry.hooks[0].command} --after`);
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
  });

  it('is synced into every app, byte for byte', () => {
    const synced = loadManifest().files.find((f) => f.path === '.claude/settings.json');
    expect(synced?.source).toBe(SOURCE);
    expect(synced?.apps).toEqual(['BoardGames', 'fog-and-frontier', 'sift']);
    expect(synced?.variants).toEqual({});
  });
});
