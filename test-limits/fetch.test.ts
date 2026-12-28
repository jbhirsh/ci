import { execFileSync } from 'node:child_process';
import { existsSync, rmSync } from 'node:fs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { git, texts, type Git } from './fetch.ts';

vi.mock('node:child_process', () => ({ execFileSync: vi.fn(() => 'out') }));

/** A git that knows each path's sha and each sha's text, and records what it was asked. */
function fake(broken = '') {
  const asked: string[][] = [];
  const dirs: string[] = [];
  const run: Git = (dir, args) => {
    dirs.push(dir);
    asked.push(args);
    if (args[0] === broken) throw new Error(`${broken} failed`);
    if (args[0] === 'rev-parse') return `sha-of-${args[1]}\n`;
    if (args[0] === 'cat-file') return `text of ${args[2]}`;
    return '';
  };
  return { run, asked, dirs };
}

const fetched = (asked: string[][]) => asked.filter((a) => a[0] === 'fetch').map((a) => a.slice(6));

describe('texts', () => {
  it('fetches the commits without files, then the blobs wanted, once each', () => {
    const { run, asked } = fake();
    const got = texts(
      'o/r',
      [{ sha: 'a' }, { commit: 'M', path: 'x.test.ts' }, { sha: 'a' }, { commit: 'M', path: 'y.test.ts' }],
      run,
    );
    expect(got).toEqual(['text of a', 'text of sha-of-M:x.test.ts', 'text of a', 'text of sha-of-M:y.test.ts']);
    expect(fetched(asked)).toEqual([['M'], ['a', 'sha-of-M:x.test.ts', 'sha-of-M:y.test.ts']]);
    expect(asked[0]).toEqual(['init', '-q', '--bare']);
    expect(asked[1]).toEqual([
      'fetch',
      '-q',
      '--no-tags',
      '--depth=1',
      '--filter=blob:none',
      'https://github.com/o/r.git',
      'M',
    ]);
  });

  it('fetches no commit when none is wanted', () => {
    const { run, asked } = fake();
    texts('o/r', [{ sha: 'a' }], run);
    expect(fetched(asked)).toEqual([['a']]);
  });

  it.each(['', 'fetch'])('removes its repository, when git "%s" fails too', (broken) => {
    const { run, dirs } = fake(broken);
    const read = () => texts('o/r', [{ sha: 'a' }], run);
    if (broken) expect(read).toThrow('fetch failed');
    else read();
    expect(existsSync(dirs[0])).toBe(false);
  });
});

describe('texts, when its repository is already gone', () => {
  it('still answers', () => {
    const { run } = fake();
    const gone: Git = (dir, args) => {
      if (args[0] === 'cat-file') rmSync(dir, { recursive: true, force: true });
      return run(dir, args);
    };
    expect(texts('o/r', [{ sha: 'a' }], gone)).toEqual(['text of a']);
  });
});

describe('git', () => {
  afterEach(() => vi.unstubAllEnvs());

  /** The environment git was given, run with `token` as GH_TOKEN. */
  function ran(token: string) {
    vi.stubEnv('GH_TOKEN', token);
    vi.stubEnv('GIT_CONFIG_COUNT', undefined);
    vi.stubEnv('GIT_DIR', '/elsewhere');
    vi.stubEnv('GIT_WORK_TREE', '/elsewhere');
    vi.stubEnv('KEPT', 'kept');
    vi.mocked(execFileSync).mockClear();
    expect(git('/d', ['status'])).toBe('out');
    const [command, args, options] = vi.mocked(execFileSync).mock.calls[0];
    expect([command, args]).toEqual(['git', ['-C', '/d', 'status']]);
    expect(options).toMatchObject({ encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'], maxBuffer: 67_108_864 });
    return (options as { env: NodeJS.ProcessEnv }).env;
  }

  it('keeps the environment, but not what names another repository', () => {
    const env = ran('');
    expect(env).toMatchObject({ KEPT: 'kept', GIT_TERMINAL_PROMPT: '0' });
    expect([env.GIT_DIR, env.GIT_WORK_TREE, env.GIT_CONFIG_COUNT]).toEqual([undefined, undefined, undefined]);
  });

  it('signs in with a token, by environment', () => {
    expect(ran('secret')).toMatchObject({
      GIT_CONFIG_COUNT: '1',
      GIT_CONFIG_KEY_0: 'http.https://github.com/.extraheader',
      GIT_CONFIG_VALUE_0: `AUTHORIZATION: basic ${Buffer.from('x-access-token:secret').toString('base64')}`,
    });
  });
});
