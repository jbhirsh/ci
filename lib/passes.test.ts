import { execFileSync, spawn } from 'node:child_process';
import {
  chmodSync,
  cpSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  unlinkSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { contentKey, main, passes, RELATED } from './passes.ts';
import { NO_TIDYING } from './test-copy.ts';
import { runAsScript } from './test-script.ts';

/** The git and file-writing helpers for the checkout at `root`. */
function make(root: string) {
  const git = (...args: string[]) => execFileSync('git', args, { cwd: root, stdio: 'pipe' });
  const write = (file: string, body: string) => {
    mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
    writeFileSync(path.join(root, file), body);
  };
  return { root, git, write };
}

/** The checkout each test starts from, committed once: a copy takes no git. */
let template = '';
beforeAll(() => {
  template = mkdtempSync(path.join(tmpdir(), 'template-'));
  const { git, write } = make(template);
  git('init', '-q');
  write('.gitignore', 'node_modules\n');
  write('a.ts', 'one\n');
  write('node_modules/.package-lock.json', '{}');
  git('add', '.');
  git(...NO_TIDYING, '-c', 'user.name=D', '-c', 'user.email=d@e.f', 'commit', '-q', '-m', 'x');
});

function checkout() {
  const root = mkdtempSync(path.join(tmpdir(), 'checkout-'));
  cpSync(template, root, { recursive: true });
  return make(root);
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe('contentKey', () => {
  it('is the same for the same content, committed or not', () => {
    const { root, git, write } = checkout();
    const first = contentKey(root);
    expect(first).toMatch(/^[0-9a-f]{64}$/);
    write('a.ts', 'two\n');
    const edited = contentKey(root);
    git('-c', 'user.name=D', '-c', 'user.email=d@e.f', 'commit', '-q', '-a', '-m', 'y');
    expect(contentKey(root)).toBe(edited);
    write('a.ts', 'one\n');
    expect(contentKey(root)).toBe(first);
  });

  it.each([
    ['an edited file', (at: ReturnType<typeof checkout>) => at.write('a.ts', 'two\n')],
    ['a new untracked file', (at: ReturnType<typeof checkout>) => at.write('b.ts', 'two\n')],
    ['a deleted file', (at: ReturnType<typeof checkout>) => unlinkSync(path.join(at.root, 'a.ts'))],
    ['an executable bit', (at: ReturnType<typeof checkout>) => chmodSync(path.join(at.root, 'a.ts'), 0o755)],
    [
      'another set of installed packages',
      (at: ReturnType<typeof checkout>) => at.write('node_modules/.package-lock.json', '{"a":1}'),
    ],
  ])('changes with %s', (_what, change) => {
    const at = checkout();
    const before = contentKey(at.root);
    change(at);
    expect(contentKey(at.root)).not.toBe(before);
  });

  it("keeps the rest of the environment, git's own settings included", () => {
    const { root, write } = checkout();
    const ignored = path.join(mkdtempSync(path.join(tmpdir(), 'excludes-')), 'ignore');
    writeFileSync(ignored, 'b.ts\n');
    vi.stubEnv('GIT_CONFIG_COUNT', '1');
    vi.stubEnv('GIT_CONFIG_KEY_0', 'core.excludesFile');
    vi.stubEnv('GIT_CONFIG_VALUE_0', ignored);
    const before = contentKey(root);
    write('b.ts', 'two\n');
    expect(contentKey(root)).toBe(before);
    vi.unstubAllEnvs();
  });

  it('names a checkout with no tracked file, and one whose file name looks like a repository mode', () => {
    const { root, git, write } = checkout();
    write('x160000 y', 'z\n');
    expect(contentKey(root)).not.toBeNull();
    git('rm', '-q', '-r', '--cached', '.');
    git('-c', 'user.name=D', '-c', 'user.email=d@e.f', 'commit', '-q', '-m', 'none');
    expect(contentKey(root)).not.toBeNull();
  });

  it('leaves no scratch index behind', () => {
    const { root } = checkout();
    contentKey(root);
    expect(readdirSync(tmpdir()).filter((name) => name.startsWith('passes-'))).toEqual([]);
  });

  it('counts only a file, named for the environment, at the top', () => {
    const { root, write } = checkout();
    write('.git/info/exclude', 'x.env\nx.local.txt\nfolder.local\n');
    const before = contentKey(root);
    write('x.env', 'A=1\n');
    write('x.local.txt', 'A=1\n');
    mkdirSync(path.join(root, 'folder.local'));
    expect(contentKey(root)).toBe(before);
  });

  it('leaves the real index alone', () => {
    const { root, git, write } = checkout();
    write('b.ts', 'new\n');
    contentKey(root);
    expect(git('status', '--porcelain').toString()).toBe('?? b.ts\n');
  });

  it('reads the working tree, not the index a git hook points at', () => {
    const { root, write } = checkout();
    const before = contentKey(root);
    write('a.ts', 'two\n');
    vi.stubEnv('GIT_INDEX_FILE', path.join(root, 'no-such-index'));
    vi.stubEnv('GIT_DIR', path.join(root, 'no-such-dir'));
    const after = contentKey(root);
    expect(after).not.toBeNull();
    expect(after).not.toBe(before);
    vi.unstubAllEnvs();
  });

  it('gives no key when it cannot tell: no packages, no checkout, or a file git was told not to read', () => {
    const { root, git } = checkout();
    git('update-index', '--assume-unchanged', 'a.ts');
    expect(contentKey(root)).toBeNull();
    git('update-index', '--no-assume-unchanged', 'a.ts');
    unlinkSync(path.join(root, 'node_modules', '.package-lock.json'));
    expect(contentKey(root)).toBeNull();
    expect(contentKey(mkdtempSync(path.join(tmpdir(), 'bare-')))).toBeNull();
  });
});

describe('what else a check reads', () => {
  it.each(['.env', '.env.local', 'dev.local'])('changes with the ignored %s', (file) => {
    const at = checkout();
    at.write('.git/info/exclude', `${file}\n`);
    const before = contentKey(at.root);
    at.write(file, 'A=1\n');
    expect(contentKey(at.root)).not.toBe(before);
  });

  it('changes with a reinstall that leaves the package list the same', () => {
    const { root } = checkout();
    const before = contentKey(root);
    const later = new Date(Date.now() + 60_000);
    utimesSync(path.join(root, 'node_modules', '.package-lock.json'), later, later);
    expect(contentKey(root)).not.toBe(before);
  });

  it('sees a rewrite of the same size in the same second as the last one', () => {
    const { root, git, write } = checkout();
    write('a.ts', 'two\n');
    git('add', 'a.ts');
    const before = contentKey(root);
    write('a.ts', 'six\n');
    expect(contentKey(root)).not.toBe(before);
  });

  it('gives no key with a repository inside, whose files it cannot see', () => {
    const { root } = checkout();
    const inner = path.join(root, 'inner');
    execFileSync('git', ['init', '-q', inner]);
    execFileSync('git', ['-c', 'user.name=D', '-c', 'user.email=d@e.f', 'commit', '-q', '--allow-empty', '-m', 'x'], {
      cwd: inner,
    });
    expect(contentKey(root)).toBeNull();
  });
});

describe('passes', () => {
  it('answers only for the check and content recorded', () => {
    const { root, write } = checkout();
    const store = passes(root);
    const lint = { command: ['npm', 'run', '--silent', 'lint'] };
    const before = store.key()!;
    expect(store.passed(before, lint)).toBe(false);
    store.record(before, lint);
    expect(store.passed(before, lint)).toBe(true);
    expect(store.passed(before, { command: ['npm', 'run', '--silent', 'typecheck'] })).toBe(false);
    write('a.ts', 'two\n');
    expect(store.passed(store.key()!, lint)).toBe(false);
  });

  it('lets the tests of more files cover fewer, wherever the runner is', () => {
    const { root } = checkout();
    const store = passes(root);
    const key = store.key()!;
    store.record(key, { command: RELATED, files: ['a.ts', 'b.ts'] });
    const [name, ...flags] = RELATED;
    const command = [path.join(root, 'node_modules', '.bin', name), ...flags];
    expect(store.passed(key, { command, files: ['b.ts'] })).toBe(true);
    expect(store.passed(key, { command, files: ['b.ts', 'c.ts'] })).toBe(false);
  });
});

describe('passes, more', () => {
  const lint = { command: ['npm', 'run', 'lint'] };

  it('keeps each check it records', () => {
    const { root } = checkout();
    const store = passes(root);
    const types = { command: ['npm', 'run', 'typecheck'] };
    store.record('key', lint);
    store.record('key', types);
    expect([store.passed('key', lint), store.passed('key', types)]).toEqual([true, true]);
  });

  it('says a check has not passed where there is no repository to record it in', () => {
    const store = passes(mkdtempSync(path.join(tmpdir(), 'bare-')));
    store.record('key', lint);
    expect(store.passed('key', lint)).toBe(false);
  });

  it('runs the related tests once, even when there are none', async () => {
    vi.resetModules();
    const fresh = await import('./passes.ts');
    expect(fresh.RELATED).toEqual(['vitest', 'related', '--run', '--passWithNoTests']);
  });
});

describe('the command line', () => {
  /** A command that counts its runs and exits as told: a shell, which starts faster than Node. */
  const counting = (root: string, code = 0) => [
    'sh',
    '-c',
    `printf x >> '${path.join(root, 'node_modules', 'runs')}'; exit ${code}`,
  ];
  const runs = (root: string) => readFileSync(path.join(root, 'node_modules', 'runs'), 'utf8').length;

  it('runs a command once for one content', async () => {
    const { root } = checkout();
    vi.spyOn(console, 'log').mockImplementation(() => {});
    const argv = ['run', ...counting(root)];
    expect(await main(argv, root)).toBe(0);
    expect(await main(argv, root)).toBe(0);
    expect(runs(root)).toBe(1);
  });

  it('runs a command again for another content', async () => {
    const { root, write } = checkout();
    vi.spyOn(console, 'log').mockImplementation(() => {});
    const argv = ['run', ...counting(root)];
    expect(await main(argv, root)).toBe(0);
    write('a.ts', 'two\n');
    expect(await main(argv, root)).toBe(0);
    expect(runs(root)).toBe(2);
  });

  it('records the command as given, and says when it skips it', async () => {
    const { root } = checkout();
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    const command = counting(root);
    await main(['run', ...command], root);
    const store = passes(root);
    expect(store.passed(store.key()!, { command })).toBe(true);
    expect(log).not.toHaveBeenCalled();
    await main(['run', ...command], root);
    expect(log).toHaveBeenLastCalledWith(expect.stringContaining('already passed'));
  });

  it('records nothing for content it cannot name', async () => {
    const { root } = checkout();
    unlinkSync(path.join(root, 'node_modules', '.package-lock.json'));
    const argv = ['run', ...counting(root)];
    await main(argv, root);
    await main(argv, root);
    expect(runs(root)).toBe(2);
    expect(readdirSync(path.join(root, '.git'))).not.toContain('ci-passes');
  });

  it('runs as a script, asking for a command when given none', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const script = fileURLToPath(new URL('passes.ts', import.meta.url));
    expect(await runAsScript(script, [], {})).toBe(2);
  });

  it('runs the command after the script', async () => {
    const script = fileURLToPath(new URL('passes.ts', import.meta.url));
    expect(await runAsScript(script, ['run', 'sh', '-c', 'exit 3'], { PATH: process.env.PATH })).toBe(3);
  });

  it('records no failure: a failing command runs and fails every time', async () => {
    const { root } = checkout();
    const argv = ['run', ...counting(root, 3)];
    expect(await main(argv, root)).toBe(3);
    expect(await main(argv, root)).toBe(3);
    expect(runs(root)).toBe(2);
  });

  it('records nothing when the content changed while the command ran', async () => {
    const { root } = checkout();
    const argv = ['run', 'sh', '-c', 'printf x >> a.ts; printf x >> node_modules/runs'];
    await main(argv, root);
    execFileSync('git', ['checkout', '-q', 'a.ts'], { cwd: root });
    await main(argv, root);
    expect(runs(root)).toBe(2);
  });

  it('fails when the command cannot start, and asks for a command', async () => {
    const { root } = checkout();
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    expect(await main(['run', path.join(root, 'no-such-program')], root)).toBe(1);
    expect(error).toHaveBeenLastCalledWith(expect.stringContaining('no-such-program'));
    expect(await main(['run'], root)).toBe(2);
    expect(error).toHaveBeenLastCalledWith(expect.stringContaining('Usage:'));
    expect(await main(['other', 'x'], root)).toBe(2);
    expect(error).toHaveBeenCalledTimes(3);
  });

  it("runs the app's Vitest over the files, once for them and any subset", async () => {
    const { root, write } = checkout();
    vi.spyOn(console, 'log').mockImplementation(() => {});
    write('node_modules/.bin/vitest', '#!/bin/sh\necho "$@" >> node_modules/runs\n');
    chmodSync(path.join(root, 'node_modules', '.bin', 'vitest'), 0o755);
    expect(await main(['related', 'a.ts', 'b.ts'], root)).toBe(0);
    expect(await main(['related', 'b.ts'], root)).toBe(0);
    expect(readFileSync(path.join(root, 'node_modules', 'runs'), 'utf8')).toBe(
      'related --run --passWithNoTests a.ts b.ts\n',
    );
  });
});

describe('stopping it', () => {
  it('passes each stop signal on to the check, only while it runs', async () => {
    const { root } = checkout();
    const on = vi.spyOn(process, 'on');
    const off = vi.spyOn(process, 'off');
    const done = main(['run', process.execPath, '-e', 'setInterval(() => {}, 1000)'], root);
    const signals = ['SIGINT', 'SIGTERM', 'SIGHUP'];
    const listeners = on.mock.calls.filter(([name]) => signals.includes(String(name)));
    expect(listeners.map(([name]) => name)).toEqual(signals);
    const stop = listeners[1][1] as (signal: NodeJS.Signals) => void;
    stop('SIGTERM');
    expect(await done).toBe(1);
    expect(off.mock.calls.filter(([name]) => signals.includes(String(name)))).toEqual(listeners);
  });

  it('stops the check it started', async () => {
    const { root } = checkout();
    const started = path.join(root, 'node_modules', 'pid');
    execFileSync('mkfifo', [started]);
    const script = fileURLToPath(new URL('passes.ts', import.meta.url));
    const check = `require('fs').writeFileSync(${JSON.stringify(started)}, String(process.pid)); setInterval(() => {}, 1000)`;
    const runner = spawn(process.execPath, [script, 'run', process.execPath, '-e', check], {
      cwd: root,
      stdio: ['ignore', 'pipe', 'ignore'],
    });
    const pid = Number(await readFile(started, 'utf8'));
    const closed = new Promise((resolve) => runner.on('close', resolve));
    runner.kill('SIGTERM');
    // The check holds the output open, so it closes only once both have stopped.
    runner.stdout.resume();
    await closed;
    expect(() => process.kill(pid, 0)).toThrow();
  });
});
