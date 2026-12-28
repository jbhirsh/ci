import { describe, expect, it, vi } from 'vitest';
import { importOnly, runAsScript } from '../lib/test-script.ts';
import { passOn } from './pass-on.ts';
import type { Api } from '../lib/comment.ts';

// the script's own run asks `gh`, which this answers without starting it
vi.mock('node:child_process', async () => (await import('../lib/test-programs.ts')).childProcess);

const REPO = 'jbhirsh/BoardGames';
const [OLD, HEAD, MERGE] = ['a', 'b', 'c'].map((c) => c.repeat(40));
const ENV = {
  REPO,
  PR: '7',
  SHA: OLD,
  RUN_ID: '12',
  WORKFLOW: 'visual-shots.yml',
  APP_TOKEN: 'app',
  RESULTS: '["skipped","success"]',
  SCREENS: 'true',
};

const WAITING = 'Screenshots: taking them for aaaaaaa, as no screen changed since';

function pass(
  env: Record<string, string | undefined> = {},
  pull = {},
  { is = true, second = HEAD, shown = '' as string | null, down = false } = {},
) {
  const posted: unknown[] = [];
  const api: Api = (method, route, body, options) => {
    if (route === `repos/${REPO}/commits/${HEAD}/statuses?per_page=100`) {
      return [
        { context: 'Vercel', description: WAITING },
        { context: 'PR / Visual changes', description: shown },
        { context: 'PR / Visual changes', description: WAITING },
      ];
    }
    if (method === 'POST') {
      if (down) throw new Error('502');
      posted.push({ route, body, options });
      return null;
    }
    if (route === `repos/${REPO}/commits/${MERGE}`) return { parents: [{ sha: 'main' }, { sha: second }] };
    expect(route).toBe(`repos/${REPO}/pulls/7`);
    return {
      state: 'open',
      head: { sha: HEAD, ref: 'claude/x' },
      base: { ref: 'main' },
      merge_commit_sha: MERGE,
      ...pull,
    };
  };
  const same = vi.fn(() => is);
  const row = vi.fn();
  const compare = vi.fn(() => ({}) as never);
  const log = vi.fn();
  passOn({ ...ENV, ...env }, api, { same, row, compare }, log);
  return { posted, same, row, compare, log, api };
}

const started = (inputs: Record<string, string>, options = { token: 'app' }) => [
  {
    route: `repos/${REPO}/actions/workflows/visual-shots.yml/dispatches`,
    body: { ref: 'claude/x', inputs: { pr: '7', merge_sha: MERGE, ui: 'true', ...inputs } },
    options,
  },
];

describe('passOn', () => {
  it('starts a run for the newer commit that reuses these pictures', () => {
    const got = pass();
    expect(got.posted).toEqual(started({ pictures_of: '12' }));
    expect(got.compare).toHaveBeenCalledWith({ ...ENV }, got.api, 'main');
    expect(got.same).toHaveBeenCalledWith(OLD, HEAD, {});
    expect(got.row).not.toHaveBeenCalled();
    expect(got.log).toHaveBeenCalledWith('Started a run for bbbbbbb, which changes no screen, with these pictures.');
  });

  it('fails the row rather than start a run no review would hear, without the app’s token', () => {
    const got = pass({ APP_TOKEN: '' });
    expect(got.posted).toEqual([]);
    expect(got.row.mock.calls[0]?.[0]).toMatchObject({ SHA: HEAD, STATE: 'failure' });
  });

  it('fails a row left waiting when starting the run throws', () => {
    expect(() => pass({}, {}, { down: true, shown: WAITING })).toThrow('502');
    const row = vi.fn();
    const api: Api = (method, route) => {
      if (method === 'POST') throw new Error('502');
      if (route.includes('/statuses')) return [{ context: 'PR / Visual changes', description: WAITING }];
      if (route.includes('/commits/')) return { parents: [{}, { sha: HEAD }] };
      return { state: 'open', head: { sha: HEAD, ref: 'x' }, base: { ref: 'main' }, merge_commit_sha: MERGE };
    };
    expect(() => passOn(ENV, api, { same: () => true, compare: () => ({}) as never, row }, () => {})).toThrow('502');
    expect(row.mock.calls[0]?.[0]).toMatchObject({
      SHA: HEAD,
      STATE: 'failure',
      DESCRIPTION: "the run didn't start: re-run the job that starts it",
    });
  });

  it.each([null, 'Screenshots: taking them', 'no screenshots'])(
    'leaves a row that isn’t waiting on this run: %s',
    (shown) => {
      const row = vi.fn();
      const api: Api = (method, route) => {
        if (method === 'POST') throw new Error('502');
        if (route.includes('/statuses')) return [{ context: 'PR / Visual changes', description: shown }];
        if (route.includes('/commits/')) return { parents: [{}, { sha: HEAD }] };
        return { state: 'open', head: { sha: HEAD, ref: 'x' }, base: { ref: 'main' }, merge_commit_sha: MERGE };
      };
      expect(() => passOn(ENV, api, { same: () => true, compare: () => ({}) as never, row }, () => {})).toThrow('502');
      expect(row).not.toHaveBeenCalled();
    },
  );

  it('fails a row left waiting when the newer commit turns out to differ', () => {
    const got = pass({}, {}, { is: false, shown: WAITING });
    expect(got.row.mock.calls[0]?.[0]).toMatchObject({ STATE: 'failure' });
  });

  it.each([{ RESULTS: '["failure","cancelled"]' }, { RESULTS: '["cancelled"]' }, { SCREENS: 'false' }])(
    'has the newer commit take its own when this run has none: %o',
    (env) => {
      const got = pass(env);
      expect(got.posted).toEqual(started({}));
      expect(got.log).toHaveBeenCalledWith('Started a run for bbbbbbb, which changes no screen.');
    },
  );

  it('fails the newer commit’s row when this run failed', () => {
    const got = pass({ RESULTS: '["success","failure"]' });
    expect(got.posted).toEqual([]);
    expect(got.row).toHaveBeenCalledWith(
      expect.objectContaining({
        SHA: HEAD,
        STATE: 'failure',
        SCREENS: 'true',
        DESCRIPTION: 'the run for aaaaaaa failed, whose screens are the same: re-run its failed jobs',
      }),
      got.api,
      got.log,
    );
  });

  it.each([
    [{}, OLD],
    [{ merge_commit_sha: null }, HEAD],
  ])('fails its row when GitHub has no merge of it (%o)', (pull, second) => {
    const got = pass({}, pull, { second });
    expect(got.posted).toEqual([]);
    expect(got.row.mock.calls[0]?.[0]).toMatchObject({
      SHA: HEAD,
      STATE: 'failure',
      DESCRIPTION: "the run didn't start: re-run the job that starts it",
    });
  });

  it.each([
    ['the PR closed', { state: 'closed' }, true],
    ['the PR is still at this commit', { head: { sha: OLD, ref: 'claude/x' } }, true],
    ['the newer commit changes a screen', {}, false],
  ])('does nothing when %s', (_, pull, is) => {
    const got = pass({}, pull, { is });
    expect([got.posted, got.row.mock.calls]).toEqual([[], []]);
  });
});

describe('the script', () => {
  it('acts when run, and not on import', async () => {
    await importOnly('visual-shots/pass-on.ts');
    await expect(runAsScript('visual-shots/pass-on.ts', [], { ...ENV, PATH: '' })).rejects.toThrow();
  });
});
