// Edges decide.test.ts leaves open: a verdict's list and the exact `gh`
// command. The CLI against real git and gh: decide.mutants.integration.test.ts.

import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { stepOutputs } from '../lib/test-script.ts';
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
