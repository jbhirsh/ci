import { execFileSync, spawn } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, unlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { contentKey, main, passes, RELATED } from './passes.ts';

/** A checkout with one commit, installed packages and an ignored folder. */
function checkout() {
  const root = mkdtempSync(path.join(tmpdir(), 'checkout-'));
  const git = (...args: string[]) => execFileSync('git', args, { cwd: root, stdio: 'pipe' });
  const write = (file: string, body: string) => {
    mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
    writeFileSync(path.join(root, file), body);
  };
  git('init', '-q');
  write('.gitignore', 'node_modules\n');
  write('a.ts', 'one\n');
  write('node_modules/.package-lock.json', '{}');
  git('add', '.');
  git('-c', 'user.name=D', '-c', 'user.email=d@e.f', 'commit', '-q', '-m', 'x');
  return { root, git, write };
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
    expect(contentKey(root)).not.toBe(before);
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

describe('the command line', () => {
  /** A command that counts its runs and exits as told. */
  const counting = (root: string, code = 0) => [
    process.execPath,
    '-e',
    `require('fs').appendFileSync(${JSON.stringify(path.join(root, 'node_modules', 'runs'))}, 'x'); process.exit(${code})`,
  ];
  const runs = (root: string) => readFileSync(path.join(root, 'node_modules', 'runs'), 'utf8').length;

  it('runs a command once for one content, and again for another', async () => {
    const { root, write } = checkout();
    vi.spyOn(console, 'log').mockImplementation(() => {});
    const argv = ['run', ...counting(root)];
    expect(await main(argv, root)).toBe(0);
    expect(await main(argv, root)).toBe(0);
    expect(runs(root)).toBe(1);
    write('a.ts', 'two\n');
    expect(await main(argv, root)).toBe(0);
    expect(runs(root)).toBe(2);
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
    const script = `const fs = require('fs'); fs.appendFileSync('a.ts', 'x'); fs.appendFileSync('node_modules/runs', 'x')`;
    const argv = ['run', process.execPath, '-e', script];
    await main(argv, root);
    execFileSync('git', ['checkout', '-q', 'a.ts'], { cwd: root });
    await main(argv, root);
    expect(runs(root)).toBe(2);
  });

  it('fails when the command cannot start, and asks for a command', async () => {
    const { root } = checkout();
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    expect(await main(['run', path.join(root, 'no-such-program')], root)).toBe(1);
    expect(await main(['run'], root)).toBe(2);
    expect(await main(['other', 'x'], root)).toBe(2);
    expect(error).toHaveBeenCalled();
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
