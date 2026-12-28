import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Change } from './plan.ts';

// Loaded afresh for each test, or Stryker would miss changes to its constants.
let blockers: (typeof import('./plan.ts'))['blockers'];
let changesFor: (typeof import('./plan.ts'))['changesFor'];
let commitMessage: (typeof import('./plan.ts'))['commitMessage'];
let holds: (typeof import('./plan.ts'))['holds'];
let lineDiff: (typeof import('./plan.ts'))['lineDiff'];
let PR_TITLE: (typeof import('./plan.ts'))['PR_TITLE'];
let prBody: (typeof import('./plan.ts'))['prBody'];
let report: (typeof import('./plan.ts'))['report'];
beforeEach(async () => {
  vi.resetModules();
  ({ blockers, changesFor, commitMessage, holds, lineDiff, PR_TITLE, prBody, report } = await import('./plan.ts'));
});

const SHA = 'abcdef0123456789abcdef0123456789abcdef01';

const change = (over: Partial<Change> = {}): Change => ({
  path: '.github/workflows/hello.yml',
  source: 'sync/callers/hello.yml',
  why: undefined,
  status: 'updated',
  bytes: Buffer.from('name: hello\n'),
  stat: { added: 2, removed: 1 },
  companions: [],
  ...over,
});

describe('a plain change, with no variant and no companion', () => {
  it('has a commit body of the one sentence, naming the short sha', () => {
    expect(commitMessage(change(), SHA).body).toBe(
      "jbhirsh/ci holds the copy every app keeps in step (sync/manifest.json); this brings this repo's copy to it, from sync/callers/hello.yml at abcdef0.",
    );
  });

  it('has a PR body with no list of variants or companions', () => {
    expect(prBody({ ciSha: SHA, changes: [change()] })).toBe(
      [
        '<!-- sync-files -->',
        '## Goal',
        '',
        `- Brings this repo's copies of the files [jbhirsh/ci](https://github.com/jbhirsh/ci) keeps in step ([\`sync/manifest.json\`](https://github.com/jbhirsh/ci/blob/${SHA}/sync/manifest.json)) to [abcdef0](https://github.com/jbhirsh/ci/commit/${SHA}).`,
        "- Opened by jbhirsh/ci's sync; it merges itself once the required checks pass.",
        '- Change a synced file in jbhirsh/ci, never here: the next sync reverts a hand edit.',
        '',
        '## Changes',
        '',
        '| File | Change | Source | Lines |',
        '|---|---|---|---|',
        `| <code>.github/workflows/hello.yml</code> | updated | [<code>sync/callers/hello.yml</code>](https://github.com/jbhirsh/ci/blob/${SHA}/sync/callers/hello.yml) | +2 −1 |`,
        '',
        '## Checklist',
        '',
        '- [x] Only files jbhirsh/ci keeps in step, one commit each, byte-identical to their source.',
        '- Nothing to do: a review thread or a failing check on this PR turns the next sync run red, naming it.',
      ].join('\n'),
    );
  });

  it('is reported with no note beyond its status and lines', () => {
    expect(report('sift', [change()], SHA)).toEqual([
      `sift: would open or update one PR from bot/sync-files, "${PR_TITLE}", with 1 commit(s):`,
      '  - Sync .github/workflows/hello.yml with jbhirsh/ci (updated, +2 −1)',
    ]);
  });
});

describe('blockers, when GitHub blocks with nothing named', () => {
  const base = { threads: [], required: ['test'], checkRuns: [], mergeable: 'blocked' };

  it('says so when the required checks passed by status, naming the rules or saying unknown', () => {
    const statuses = [{ context: 'test', state: 'success' }];
    expect(blockers({ ...base, statuses })).toEqual([
      "GitHub says it is blocked with every required check passed and no review thread open: look at its merge box; main's rules are unknown",
    ]);
    expect(blockers({ ...base, statuses, ruleTypes: ['a', 'b'] })[0]).toMatch(/main's rules are a, b$/);
    expect(blockers({ ...base, statuses, ruleTypes: [] })[0]).toMatch(/main's rules are unknown$/);
  });

  it('says so when they passed by check run', () => {
    const checkRuns = [{ id: 1, name: 'test', status: 'completed', conclusion: 'success' }];
    expect(blockers({ ...base, checkRuns, statuses: [] })).toHaveLength(1);
  });

  it('says nothing while a required check has not passed', () => {
    expect(blockers({ ...base, statuses: [{ context: 'test', state: 'pending' }] })).toEqual([]);
    expect(blockers({ ...base, statuses: [] })).toEqual([]);
  });
});

describe('lineDiff', () => {
  const lines = (n: number) => Array.from({ length: n }, (_, i) => `common ${i}`);

  it('finds only the lines that differ, in the middle, at the end and at the start', () => {
    expect(lineDiff('a\nb\nc', 'a\nX\nc')).toEqual({ removed: ['b'], added: ['X'] });
    expect(lineDiff('a\na', 'a')).toEqual({ removed: ['a'], added: [] });
    expect(lineDiff('a', 'a\na')).toEqual({ removed: [], added: ['a'] });
    expect(lineDiff('x\na', 'a')).toEqual({ removed: ['x'], added: [] });
    expect(lineDiff('a', 'x\na')).toEqual({ removed: [], added: ['x'] });
    expect(lineDiff('same\ntext', 'same\ntext')).toEqual({ removed: [], added: [] });
  });

  it('works out a difference of exactly 4 million cells', () => {
    const exact = lineDiff(['p', ...lines(1998), 'q'].join('\n'), ['r', ...lines(1998), 's'].join('\n'));
    expect(exact).toEqual({ removed: ['p', 'q'], added: ['r', 's'] });
  });

  it('gives up on a difference past 4 million cells', () => {
    const over = lineDiff(['p', ...lines(1999), 'q'].join('\n'), ['r', ...lines(1998), 's'].join('\n'));
    expect(over.removed).toHaveLength(2001);
    expect(over.added).toHaveLength(2000);
  });
});

describe('holds', () => {
  it('does not look inside a value that is not an object', () => {
    expect(holds({ a: 'x' }, ['a', '0'])).toBe(false);
    expect(holds({ a: { b: 1 } }, ['a', 'b'])).toBe(true);
    expect(holds({ a: null }, ['a', 'b'])).toBe(false);
  });
});

describe('changesFor status', () => {
  it('says added for a file the app lacks and updated for one it has', () => {
    const files = [{ path: 'f', source: 's', why: undefined, companions: [] }] as never;
    const added = changesFor(
      files,
      () => Buffer.from('x'),
      () => null,
      {},
    );
    const updated = changesFor(
      files,
      () => Buffer.from('x'),
      () => Buffer.from('y'),
      {},
    );
    expect([added[0].status, updated[0].status]).toEqual(['added', 'updated']);
  });
});
