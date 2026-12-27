import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, readlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it, vi } from 'vitest';
import { AUTO_MODE, setup, withHooks } from './setup.ts';

const clone = fileURLToPath(new URL('..', import.meta.url)).replace(/\/$/, '');
const shared = JSON.parse(readFileSync(join(clone, 'sync/claude/settings.json'), 'utf8'));
const home = () => mkdtempSync(join(tmpdir(), 'home-'));
const read = (h: string) => JSON.parse(readFileSync(join(h, '.claude/settings.json'), 'utf8'));
const link = (h: string) => readlinkSync(join(h, '.claude/rules/jbhirsh-ci.md'));

const mine = { matcher: 'Bash', hooks: [{ command: 'echo mine' }] };
const old = { matcher: 'Bash', hooks: [{ command: 'x="$HOME/.claude/rules/jbhirsh-ci.md"; old' }] };

describe('withHooks', () => {
  it('replaces an earlier copy of ours and keeps every other hook and setting', () => {
    const out = withHooks(
      { model: 'm', hooks: { PreToolUse: [mine, old], SessionEnd: [mine] } },
      { hooks: { PreToolUse: [old], Stop: [old] } },
    );
    expect(out).toEqual({ model: 'm', hooks: { PreToolUse: [mine, old], SessionEnd: [mine], Stop: [old] } });
  });

  it('keeps another command grouped with ours, and a hook that has no command', () => {
    const prompt = { hooks: [{ type: 'prompt' }] };
    const mixed = { matcher: 'Bash', hooks: [...mine.hooks, ...old.hooks] };
    expect(withHooks({ hooks: { Stop: [mixed, prompt] } }, {}).hooks).toEqual({ Stop: [mine, prompt] });
  });

  it('removes our hooks from an event the shared settings have none for', () => {
    expect(withHooks({ hooks: { Stop: [old] } }, {}).hooks).toEqual({ Stop: [] });
  });
});

describe('setup', () => {
  it('links the rules and leaves the settings alone off the cloud', () => {
    const h = home();
    setup({ home: h, clone });
    setup({ home: h, clone });
    expect(link(h)).toBe(join(clone, 'claude-rules/CLAUDE.md'));
    expect(() => read(h)).toThrow();
  });

  it('writes the hooks and auto mode for a new cloud session, the same on a second run', () => {
    const h = home();
    setup({ home: h, clone, cloud: true });
    setup({ home: h, clone, cloud: true });
    expect(read(h)).toEqual({ autoMode: AUTO_MODE, hooks: shared.hooks });
    expect(read(h).autoMode.allow).toEqual([
      '$defaults',
      expect.any(String),
      expect.stringContaining('never covers main'),
    ]);
  });

  it('adds no auto mode to settings that already exist', () => {
    const h = home();
    mkdirSync(join(h, '.claude'));
    writeFileSync(join(h, '.claude/settings.json'), '{"model":"m"}');
    setup({ home: h, clone, cloud: true });
    expect(read(h)).toEqual({ model: 'm', hooks: shared.hooks });
  });

  it('throws, naming the path, where the clone has no rules', () => {
    expect(() => setup({ home: home(), clone: '/nowhere' })).toThrow('/nowhere/claude-rules/CLAUDE.md');
  });

  it('runs as a command', () => {
    const h = home();
    execFileSync(process.execPath, [join(clone, 'claude-rules/setup.ts'), '--cloud'], {
      env: { ...process.env, HOME: h },
    });
    expect(link(h)).toBe(join(clone, 'claude-rules/CLAUDE.md'));
    expect(read(h).hooks).toEqual(shared.hooks);
  });

  // In this process too, where the mutation run can see which arguments the command line reads.
  // The home is mocked: in a worker thread, `homedir()` doesn't follow a stubbed HOME.
  it('passes --cloud on from its command line', async () => {
    const h = home();
    const argv = process.argv;
    vi.doMock('node:os', async (original) => ({ ...(await original()), homedir: () => h }));
    process.argv = [process.execPath, join(clone, 'claude-rules/setup.ts'), '--cloud'];
    try {
      vi.resetModules();
      await import('./setup.ts');
      expect(read(h).hooks).toEqual(shared.hooks);
      // Read from a fresh import, so a change to the allowance itself shows.
      expect(read(h).autoMode.allow).toEqual([
        '$defaults',
        expect.any(String),
        expect.stringContaining('never covers main'),
      ]);
    } finally {
      process.argv = argv;
      vi.doUnmock('node:os');
    }
  });

  it('sets nothing up when only imported', async () => {
    const h = home();
    vi.doMock('node:os', async (original) => ({ ...(await original()), homedir: () => h }));
    try {
      vi.resetModules();
      await import('./setup.ts');
      expect(() => link(h)).toThrow();
    } finally {
      vi.doUnmock('node:os');
    }
  });
});
