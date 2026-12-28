import { spawnSync } from 'node:child_process';
import { chmodSync, mkdtempSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { checkGh, commandIn, ghIn } from './gh.ts';
import { runAsScript } from './test-script.ts';

describe('checkGh, running gh', () => {
  /**
   * Runs checkGh with a fake gh first on PATH, printing this version (or no gh at all).
   */
  function withFakeGh(version: string | null) {
    const dir = mkdtempSync(path.join(tmpdir(), 'fake-gh-'));
    if (version) {
      const gh = path.join(dir, 'gh');
      // The version only for `--version`, as gh prints its usage otherwise.
      writeFileSync(gh, `#!/bin/sh\n[ "$1" = --version ] && echo "gh version ${version} (2026-09-01)"\nexit 0\n`);
      chmodSync(gh, 0o755);
    }
    const saved = process.env.PATH;
    process.env.PATH = version ? `${dir}${path.delimiter}${saved}` : dir;
    try {
      checkGh();
    } finally {
      process.env.PATH = saved;
    }
  }

  it('passes a gh at 2.99 and refuses an older one or none', () => {
    expect(() => withFakeGh('2.99.0')).not.toThrow();
    expect(() => withFakeGh('2.89.0')).toThrow('yours is 2.89.0');
    expect(() => withFakeGh(null)).toThrow('none found');
  });

  /** Runs checkGh for an issue with this gh script (or none) on PATH. */
  function issueHelpFrom(script: string | null) {
    const dir = mkdtempSync(path.join(tmpdir(), 'fake-gh-'));
    if (script) {
      writeFileSync(path.join(dir, 'gh'), `#!/bin/sh\n${script}\n`);
      chmodSync(path.join(dir, 'gh'), 0o755);
    }
    const saved = process.env.PATH;
    process.env.PATH = script ? `${dir}${path.delimiter}${saved}` : dir;
    try {
      checkGh(() => 'gh version 2.104.0 (2026-11-01)', { issue: true });
    } finally {
      process.env.PATH = saved;
    }
  }

  it("reads gh issue edit's help from stderr as well as stdout", () => {
    const help = '[ "$1 $2 $3" = "issue edit --help" ] && echo "  --attach file"';
    expect(() => issueHelpFrom(help)).not.toThrow();
    expect(() => issueHelpFrom(`${help} >&2`)).not.toThrow();
    expect(() => issueHelpFrom('echo "  --title string"')).toThrow('has no `gh issue edit --attach`');
  });

  it("throws why gh issue edit's help couldn't run, rather than call it flagless", () => {
    expect(() => issueHelpFrom(null)).toThrow(/ENOENT/);
  });
});

describe('commandIn and ghIn', () => {
  it('run in the folder given, and throw on a failure unless allowed', () => {
    const cwd = realpathSync(mkdtempSync(path.join(tmpdir(), 'lib-gh-cwd-')));
    expect(commandIn('pwd', cwd)([]).stdout).toBe(`${cwd}\n`);
    expect(commandIn('sh', cwd)(['-c', 'echo nope >&2; exit 3'], { allowFail: true })).toEqual({
      status: 3,
      stdout: '',
      stderr: 'nope\n',
    });
    expect(() => commandIn('sh', cwd)(['-c', 'echo nope >&2; exit 3'])).toThrow(/^sh -c failed: nope$/);
  });

  it("ends a failure's message with the last 800 characters of what it printed, trimmed", () => {
    const cwd = realpathSync(mkdtempSync(path.join(tmpdir(), 'lib-gh-cwd-')));
    const long = `${'a'.repeat(900)}${'b'.repeat(800)}`;
    expect(() => commandIn('sh', cwd)(['-c', `echo ${long} >&2; exit 1`])).toThrow(
      new RegExp(`^sh -c failed: b{800}$`),
    );
  });

  it('runs gh in the given directory', () => {
    // A fake gh first on PATH: it prints where it ran, and fails on "fail".
    const bin = mkdtempSync(path.join(tmpdir(), 'lib-gh-bin-'));
    const fake = path.join(bin, 'gh');
    writeFileSync(fake, '#!/bin/sh\n[ "$1" = fail ] && { echo nope >&2; exit 1; }\npwd\n');
    chmodSync(fake, 0o755);
    const cwd = realpathSync(mkdtempSync(path.join(tmpdir(), 'lib-gh-cwd-')));
    const saved = process.env.PATH;
    process.env.PATH = `${bin}${path.delimiter}${saved}`;
    try {
      expect(ghIn(cwd)(['pr', 'view'])).toEqual({ status: 0, stdout: `${cwd}\n`, stderr: '' });
      expect(ghIn(cwd)(['fail'], { allowFail: true })).toEqual({
        status: 1,
        stdout: '',
        stderr: 'nope\n',
      });
      expect(() => ghIn(cwd)(['fail'])).toThrow('gh fail failed: nope');
    } finally {
      process.env.PATH = saved;
    }
  });
});

describe('main, the command line', () => {
  /** The script's run with a fake gh of these lines first on PATH. */
  function runWith(gh: string, ...args: string[]) {
    const dir = mkdtempSync(path.join(tmpdir(), 'fake-gh-'));
    writeFileSync(path.join(dir, 'gh'), `#!/bin/sh\n${gh}\n`);
    chmodSync(path.join(dir, 'gh'), 0o755);
    const env = { ...process.env, PATH: `${dir}${path.delimiter}${process.env.PATH}` };
    return spawnSync(process.execPath, [path.join(import.meta.dirname, 'gh.ts'), ...args], { env, encoding: 'utf8' });
  }

  it('fails as a script on an old gh', () => {
    const old = runWith('echo "gh version 2.89.0 (2026-03-26)"', 'check');
    expect(old.status).toBe(1);
    expect(old.stderr).toContain('yours is 2.89.0');
  });

  it.each([
    ['a new gh', 'echo "gh version 2.99.0 (2026-09-01)"', ['check']],
    [
      "a gh 2.104 whose issue edit's help lists --attach, asked as gh is",
      '[ "$1" = issue ] && { echo "  --attach file"; exit 0; }\necho "gh version 2.104.0 (2026-11-01)"',
      ['check', '--issue'],
    ],
  ])('passes as a script with %s, printing nothing', (_, gh, args) => {
    expect(runWith(gh, ...args)).toMatchObject({ status: 0, stdout: '' });
  });
});

describe('main, run as a script in this process', () => {
  // The child-process test above, in process, so coverage and Stryker see the
  // script's own lines run (lib/test-script.ts).
  const script = path.join(import.meta.dirname, 'gh.ts');
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('runs as a script, with a fake gh first on PATH', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    // The child test's empty stdout: neither console.log nor a write to it.
    const stdout = vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
    const dir = mkdtempSync(path.join(tmpdir(), 'fake-gh-'));
    writeFileSync(path.join(dir, 'gh'), '#!/bin/sh\necho "gh version 2.89.0 (2026-03-26)"\n');
    chmodSync(path.join(dir, 'gh'), 0o755);
    const env = { ...process.env, PATH: `${dir}${path.delimiter}${process.env.PATH}` };
    expect(await runAsScript(script, ['check'], env)).toBe(1);
    expect(error).toHaveBeenCalledTimes(1);
    expect(error.mock.calls[0][0]).toContain('yours is 2.89.0');
    error.mockClear();
    writeFileSync(path.join(dir, 'gh'), '#!/bin/sh\necho "gh version 2.99.0 (2026-09-01)"\n');
    expect(await runAsScript(script, ['check'], env)).toBe(0);
    // gh 2.104 whose issue edit's help lists --attach, asked as gh is.
    writeFileSync(
      path.join(dir, 'gh'),
      '#!/bin/sh\n[ "$1" = issue ] && { echo "  --attach file"; exit 0; }\necho "gh version 2.104.0 (2026-11-01)"\n',
    );
    expect(await runAsScript(script, ['check', '--issue'], env)).toBe(0);
    expect(error).not.toHaveBeenCalled();
    expect(log).not.toHaveBeenCalled();
    expect(stdout).not.toHaveBeenCalled();
  });
});
