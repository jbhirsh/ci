// The edges of decide.ts that decide.test.ts leaves open: what a verdict lists,
// the exact `gh` command, and the command line run against a real git and gh.

import { spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { runAsScript, stepOutputs } from '../lib/test-script.ts';
import { decide, main } from './decide.ts';
import { settings } from './settings.ts';

const SHOWN = settings({ shows: ['src/**'], ignore: [] });
const SHA = 'abcdef1234567890';

// Outputs print instead of reaching the real job's, should these run in Actions.
beforeEach(() => {
  vi.stubEnv('GITHUB_OUTPUT', '');
  vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe('decide', () => {
  it('lists no files for a verdict that has no list to give', () => {
    expect(decide({ event: 'push', since: null, changed: null, settings: SHOWN })).toEqual({
      capture: true,
      reason: 'no successful run to count from',
      shown: [],
    });
    expect(decide({ event: 'push', since: SHA, changed: null, settings: SHOWN })).toEqual({
      capture: true,
      reason: "abcdef1 isn't in the history",
      shown: [],
    });
  });
});

describe('main', () => {
  const root = mkdtempSync(path.join(tmpdir(), 'decide-mutants-'));
  const push = {
    GITHUB_EVENT_NAME: 'push',
    GITHUB_REPOSITORY: 'o/r',
    GITHUB_WORKFLOW_REF: 'o/r/.github/workflows/readme-screenshots.yml@refs/heads/main',
  };

  it('asks gh for the last successful run of the workflow on main, nothing more', () => {
    const calls: [string, string[]][] = [];
    main(
      push,
      (command, args) => {
        calls.push([command, args]);
        return '';
      },
      root,
    );
    expect(calls).toEqual([
      [
        'gh',
        [
          'run',
          'list',
          '--repo',
          'o/r',
          '--workflow',
          'readme-screenshots.yml',
          '--branch',
          'main',
          '--status',
          'success',
          '--limit',
          '1',
          '--json',
          'headSha',
          '--jq',
          '.[0].headSha // empty',
        ],
      ],
    ]);
  });

  it('names no repository when it has none', () => {
    const calls: string[][] = [];
    main(
      { ...push, GITHUB_REPOSITORY: undefined },
      (_command, args) => {
        calls.push(args);
        return '';
      },
      root,
    );
    expect(calls[0].slice(2, 4)).toEqual(['--repo', '']);
  });

  it('sets the capture output to true or false', () => {
    const out = stepOutputs();
    vi.stubEnv('GITHUB_OUTPUT', out.file);
    main({ GITHUB_EVENT_NAME: 'workflow_dispatch' }, () => '', root);
    expect(out.read()).toEqual({ capture: 'true' });
  });
});

describe('decide.ts as a script', () => {
  const script = fileURLToPath(new URL('./decide.ts', import.meta.url));

  /** A git checkout of the app at two commits, `src/a.ts` changing between them. */
  function checkout() {
    const dir = mkdtempSync(path.join(tmpdir(), 'decide-app-'));
    const git = (...args: string[]) =>
      spawnSync(
        'git',
        ['-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'commit.gpgsign=false', ...args],
        { cwd: dir, encoding: 'utf8' },
      );
    git('init', '-q');
    mkdirSync(path.join(dir, '.github'));
    writeFileSync(
      path.join(dir, '.github', 'ci.json'),
      JSON.stringify({ 'readme-screenshots': { shows: ['src/**'] } }),
    );
    git('add', '-A');
    git('commit', '-q', '-m', 'first');
    const first = git('rev-parse', 'HEAD').stdout.trim();
    mkdirSync(path.join(dir, 'src'));
    writeFileSync(path.join(dir, 'src', 'a.ts'), 'x');
    git('add', '-A');
    git('commit', '-q', '-m', 'second');
    return { dir, first };
  }

  it('asks gh and git in the app’s checkout, and prints the verdict', async () => {
    const { dir, first } = checkout();
    const bin = mkdtempSync(path.join(tmpdir(), 'decide-bin-'));
    writeFileSync(
      path.join(bin, 'gh'),
      `#!${process.execPath}\nprocess.stdout.write(${JSON.stringify(first)} + '\\n');\n`,
    );
    chmodSync(path.join(bin, 'gh'), 0o755);
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    const out = stepOutputs();
    const code = await runAsScript(script, [], {
      ...push(),
      APP_ROOT: dir,
      GITHUB_OUTPUT: out.file,
      PATH: `${bin}${path.delimiter}${process.env.PATH}`,
    });
    expect(code).toBe(0);
    expect(log.mock.calls).toEqual([
      [`readme-screenshots: retake them: what they show changed since ${first.slice(0, 7)}.`],
      ['  src/a.ts'],
    ]);
    expect(out.read()).toEqual({ capture: 'true' });
    expect(readFileSync(out.file, 'utf8')).toContain('true');
  });

  function push() {
    return {
      GITHUB_EVENT_NAME: 'push',
      GITHUB_REPOSITORY: 'o/r',
      GITHUB_WORKFLOW_REF: 'o/r/.github/workflows/readme-screenshots.yml@refs/heads/main',
    };
  }
});
