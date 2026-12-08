import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { TOOLS, findSelftests } from './selftests.ts';
import { importOnly, runAsScript } from './test-script.ts';

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));

const made: string[] = [];
afterEach(() => {
  for (const dir of made.splice(0)) rmSync(dir, { recursive: true, force: true });
});

/**
 * A checkout holding these files (empty), and lib/selftests.ts itself.
 */
function checkout(files: string[]) {
  const dir = mkdtempSync(path.join(tmpdir(), 'selftests-'));
  made.push(dir);
  for (const file of files) {
    mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
    writeFileSync(path.join(dir, file), '');
  }
  mkdirSync(path.join(dir, 'lib'), { recursive: true });
  copyFileSync(path.join(root, 'lib', 'selftests.ts'), path.join(dir, 'lib', 'selftests.ts'));
  copyFileSync(path.join(root, 'lib', 'entry.ts'), path.join(dir, 'lib', 'entry.ts'));
  return dir;
}

describe('findSelftests', () => {
  it("finds every listed tool's self-test in this repo, and nothing unlisted", () => {
    const { files, problems } = findSelftests(root);
    expect(problems).toEqual([]);
    expect(files).toHaveLength(TOOLS.length);
    expect(files).toContain('sync/selftest.ts');
  });

  it("takes each listed tool's selftest.ts", () => {
    const dir = checkout(['a/selftest.ts', 'b/selftest.ts']);
    expect(findSelftests(dir, ['a', 'b'])).toEqual({
      files: ['a/selftest.ts', 'b/selftest.ts'],
      problems: [],
    });
  });

  it('names a listed tool with no self-test, one of another extension, and one the list misses', () => {
    const dir = checkout([
      'a/selftest.mjs',
      'a/selftest.ts',
      'b/selftest.test.mjs',
      'c/selftest.mjs',
      'c/selftest.ts',
      'd/selftest.mts',
      'a/sub/selftest.ts',
      'selftest.mjs',
      '.hidden/selftest.mjs',
      'node_modules/x/selftest.mjs',
    ]);
    const { files, problems } = findSelftests(dir, ['a', 'b']);
    expect(files).toEqual(['a/selftest.ts']);
    expect(problems).toEqual([
      'b: no selftest.ts, so CI would run no self-test for it: restore it, or take b out of TOOLS in lib/selftests.ts',
      'a/selftest.mjs: CI runs only selftest.ts: rename it',
      "a/sub/selftest.ts: CI runs only a tool's own <tool>/selftest.ts: move it there",
      'c/selftest.mjs: CI runs only selftest.ts: rename it',
      'c/selftest.ts: c is not in TOOLS in lib/selftests.ts: add it, so CI runs it',
      'd/selftest.mts: CI runs only selftest.ts: rename it',
    ]);
  });
});

describe('findSelftests, ordering and naming', () => {
  it('lists the problems sorted by path, not in the order folders are read', () => {
    // Node reads each folder's names sorted (libuv's scandir), so a walk
    // folder by folder reaches a/ before a-b/; sorted whole, a-b/ (as '-'
    // sorts before '/') comes first.
    const dir = checkout(['a/selftest.mjs', 'a-b/selftest.mjs']);
    expect(findSelftests(dir, []).problems).toEqual([
      'a-b/selftest.mjs: CI runs only selftest.ts: rename it',
      'a/selftest.mjs: CI runs only selftest.ts: rename it',
    ]);
  });

  it('takes no file whose name only ends in selftest', () => {
    const dir = checkout(['a/selftest.ts', 'a/notselftest.ts', 'c/myselftest.mjs']);
    expect(findSelftests(dir, ['a'])).toEqual({ files: ['a/selftest.ts'], problems: [] });
  });
});

describe('the command line, in process', () => {
  /** Runs `run` in this process, collecting what it prints. */
  async function printed<T>(run: () => Promise<T>) {
    const out: string[] = [];
    const err: string[] = [];
    const log = vi.spyOn(console, 'log').mockImplementation((line) => void out.push(line));
    const error = vi.spyOn(console, 'error').mockImplementation((line) => void err.push(line));
    try {
      return { status: await run(), out, err };
    } finally {
      log.mockRestore();
      error.mockRestore();
    }
  }

  /** Runs the script at `file` as `node <file>` would. */
  const cli = (file: string) => printed(() => runAsScript(file, [], { ...process.env }));

  it('does nothing when imported as a module', async () => {
    expect(await printed(() => importOnly(path.join(root, 'lib', 'selftests.ts')))).toEqual({
      status: undefined,
      out: [],
      err: [],
    });
  });

  it('prints the self-tests to run, one a line, and exits 0', async () => {
    expect(await cli(path.join(root, 'lib', 'selftests.ts'))).toEqual({
      status: 0,
      out: [findSelftests(root).files.join('\n')],
      err: [],
    });
  });

  it('prints each problem and nothing to run, and exits 1', async () => {
    const dir = checkout(['a/selftest.mjs']);
    const { status, out, err } = await cli(path.join(dir, 'lib', 'selftests.ts'));
    expect(status).toBe(1);
    expect(out).toEqual([]);
    expect(err).toHaveLength(TOOLS.length + 1);
    expect(err[0]).toBe(
      `selftests: ${TOOLS[0]}: no selftest.ts, so CI would run no self-test for it: restore it, or take ${TOOLS[0]} out of TOOLS in lib/selftests.ts`,
    );
    expect(err.at(-1)).toBe('selftests: a/selftest.mjs: CI runs only selftest.ts: rename it');
  });
});

describe('the command line, as CI runs it', () => {
  const run = (dir: string) =>
    spawnSync(process.execPath, [path.join(dir, 'lib', 'selftests.ts')], { encoding: 'utf8' });

  it('prints the self-tests to run', () => {
    const result = run(root);
    expect(result.status).toBe(0);
    expect(result.stdout.trim().split('\n')).toEqual(findSelftests(root).files);
  });

  it('fails, printing nothing to run, when a listed self-test is missing', () => {
    // Every tool's self-test but sync's, as after a rename the list missed.
    const dir = checkout(TOOLS.filter((t) => t !== 'sync').map((t) => `${t}/selftest.ts`));
    const result = run(dir);
    expect(result.status).toBe(1);
    expect(result.stdout).toBe('');
    expect(result.stderr).toMatch(/^selftests: sync: no selftest\.ts/);
  });
});
