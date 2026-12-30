import { describe, expect, it } from 'vitest';
import { MergeTokenError, decide, draftStep, enable, isAutofix } from './enable.ts';

const PR = {
  state: 'OPEN',
  author: { login: 'app/dependabot' },
  headRefName: 'dependabot/npm_and_yarn/all-updates-123',
  autoMergeRequest: null,
};

describe('decide, exactly', () => {
  it.each([
    ['xdependabot', 'dependabot/npm_and_yarn/x', []],
    ['dependabot[bot]x', 'dependabot/npm_and_yarn/x', []],
    ['app/dependabot', 'a/dependabot/npm_and_yarn/x', []],
    ['app/dependabot', 'dependabot/npm_and_yarn/x', ['xauto_merge_enabled']],
    ['app/dependabot', 'dependabot/npm_and_yarn/x', ['auto_merge_enabled_later']],
    ['app/dependabot', 'dependabot/npm_and_yarn/x', ['auto_merge_paused']],
  ])('judges author %s, branch %s and events %j by their whole text', (login, branch, events) => {
    const verdict = decide({ ...PR, author: { login }, headRefName: branch }, events);
    // Only the last three name Dependabot and an npm branch right: they are let through.
    expect(verdict.enable).toBe(events.length > 0);
  });

  it('says why a screen change holds it, with and without a status', () => {
    expect(decide(PR, [], 'No visual changes').enable).toBe(true);
    expect(decide(PR, [], 'No screens taken').enable).toBe(true);
    expect(decide(PR, [], 'No visual changes!').enable).toBe(false);
    expect(decide(PR, [], null).reason).toBe('waiting for Visual changes on its head');
    expect(decide(PR, [], 'x').reason).toBe('Visual changes says "x"; a person merges it');
  });
});

describe('decide', () => {
  it("turns auto-merge on for Dependabot's open npm PR that never had it", () => {
    expect(decide(PR, ['labeled', 'committed'])).toEqual({
      enable: true,
      reason: 'turning auto-merge on',
    });
    expect(decide({ ...PR, author: { login: 'dependabot[bot]' } }, []).enable).toBe(true);
  });

  it.each([
    [{ ...PR, state: 'MERGED' }, [], /not open/],
    [{ ...PR, author: { login: 'jbhirsh' } }, [], /not a Dependabot PR/],
    [{ ...PR, headRefName: 'dependabot/github_actions/x' }, [], /not an npm bump/],
    [{ ...PR, autoMergeRequest: { mergeMethod: 'REBASE' } }, [], /already on/],
    [PR, ['auto_merge_enabled', 'auto_merge_disabled'], /set on it before/],
    [PR, ['auto_merge_disabled'], /set on it before/],
    [PR, ['auto_merge_enabled'], /set on it before/],
    // What GitHub's timeline names a rebase auto-merge, as enable turns on.
    [PR, ['auto_rebase_enabled'], /set on it before/],
    [PR, ['auto_squash_enabled'], /set on it before/],
  ])('leaves %o alone', (pr, events, reason) => {
    const verdict = decide(pr, events);
    expect(verdict.enable).toBe(false);
    expect(verdict.reason).toMatch(reason);
  });
});

/**
 * A stand-in gh: answers from `responses` by the command's first two words,
 * recording every call.
 */
const fakeGh = (responses: Record<string, string>, calls: string[][]) => (args: string[]) => {
  calls.push(args);
  return responses[args.slice(0, 2).join(' ')] ?? '';
};

describe('enable', () => {
  const env = { GITHUB_REPOSITORY: 'jbhirsh/sift', PR_NUMBER: '208' };

  it('turns auto-merge on, by rebase, when the PR qualifies', () => {
    const calls: string[][] = [];
    const gh = fakeGh({ 'pr view': JSON.stringify(PR), 'api repos/jbhirsh/sift/issues/208/timeline': '' }, calls);
    expect(enable(env, gh)).toBe('#208: turning auto-merge on');
    expect(calls.at(-1)).toEqual(['pr', 'merge', '208', '--repo', 'jbhirsh/sift', '--auto', '--rebase']);
  });

  it('turns it on with BOT_PR_TOKEN when there is one, reading with the Actions token', () => {
    const calls: string[][] = [];
    const merged: string[][] = [];
    const warnings: string[] = [];
    const gh = fakeGh({ 'pr view': JSON.stringify(PR) }, calls);
    const merge = (args: string[]) => {
      merged.push(args);
      return '';
    };
    expect(enable(env, gh, { merge, warn: (l) => warnings.push(l) })).toBe('#208: turning auto-merge on');
    expect(merged).toEqual([['pr', 'merge', '208', '--repo', 'jbhirsh/sift', '--auto', '--rebase']]);
    expect(calls.some((args) => args[1] === 'merge')).toBe(false);
    expect(warnings).toEqual([]);
  });

  it('falls back to the Actions token without BOT_PR_TOKEN, warning that main gets no runs', () => {
    const calls: string[][] = [];
    const warnings: string[] = [];
    const gh = fakeGh({ 'pr view': JSON.stringify(PR) }, calls);
    enable(env, gh, { merge: null, warn: (l) => warnings.push(l) });
    expect(calls.at(-1)?.slice(0, 2)).toEqual(['pr', 'merge']);
    expect(warnings).toEqual([expect.stringMatching(/^jbhirsh\/sift#208: no BOT_PR_TOKEN.*no workflow on main/)]);
  });

  it("fails naming the scopes when GitHub refuses BOT_PR_TOKEN, and doesn't fall back", () => {
    const calls: string[][] = [];
    const gh = fakeGh({ 'pr view': JSON.stringify(PR) }, calls);
    const merge = () => {
      throw Object.assign(new Error('Command failed: gh pr merge'), {
        stderr: 'GraphQL: Resource not accessible by personal access token (enablePullRequestAutoMerge)',
      });
    };
    let thrown: unknown;
    try {
      enable(env, gh, { merge, warn: () => {} });
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toBeInstanceOf(MergeTokenError);
    expect((thrown as Error).message).toMatch(
      /^BOT_PR_TOKEN couldn't turn auto-merge on for jbhirsh\/sift#208 \(GraphQL: Resource not accessible by personal access token \(enablePullRequestAutoMerge\)\): it needs Contents and Pull requests read and write on jbhirsh\/sift/,
    );
    expect(calls.some((args) => args[1] === 'merge')).toBe(false);
  });

  it('merges now when GitHub refuses auto-merge because the PR is already clean', () => {
    const calls: string[][] = [];
    const merged: string[][] = [];
    const gh = fakeGh({ 'pr view': JSON.stringify(PR) }, calls);
    const merge = (args: string[]) => {
      merged.push(args);
      if (args.includes('--auto')) {
        throw Object.assign(new Error('Command failed: gh pr merge'), {
          stderr: 'GraphQL: Pull request Pull request is in clean status (enablePullRequestAutoMerge)',
        });
      }
      return '';
    };
    expect(enable(env, gh, { merge, warn: () => {} })).toBe('#208: already clean, merged now');
    expect(merged).toEqual([
      ['pr', 'merge', '208', '--repo', 'jbhirsh/sift', '--auto', '--rebase'],
      ['pr', 'merge', '208', '--repo', 'jbhirsh/sift', '--rebase'],
    ]);
  });

  it('merges now with the Actions token too, without BOT_PR_TOKEN', () => {
    const calls: string[][] = [];
    const base = fakeGh({ 'pr view': JSON.stringify(PR) }, calls);
    const gh = (args: string[]) => {
      if (args[1] === 'merge' && args.includes('--auto')) {
        calls.push(args);
        throw Object.assign(new Error('Command failed: gh pr merge'), {
          stderr: 'GraphQL: Pull request Pull request is in clean status',
        });
      }
      return base(args);
    };
    expect(enable(env, gh, { merge: null, warn: () => {} })).toBe('#208: already clean, merged now');
    expect(calls.at(-1)).toEqual(['pr', 'merge', '208', '--repo', 'jbhirsh/sift', '--rebase']);
  });

  it('rethrows any other failure of the merge as it is, with no advice on scopes', () => {
    const gh = fakeGh({ 'pr view': JSON.stringify(PR) }, []);
    for (const stderr of [
      'HTTP 502: Bad Gateway (https://api.github.com/graphql)',
      'X Pull request jbhirsh/sift#208 was already merged',
    ]) {
      const failure = Object.assign(new Error('Command failed: gh pr merge'), { stderr });
      let thrown: unknown;
      let attempts = 0;
      try {
        enable(env, gh, {
          merge: () => {
            attempts += 1;
            throw failure;
          },
          warn: () => {},
        });
      } catch (error) {
        thrown = error;
      }
      expect(thrown).toBe(failure);
      expect(thrown).not.toBeInstanceOf(MergeTokenError);
      expect(attempts).toBe(1); // only "clean status" earns a second, immediate merge
    }
  });

  it.each([
    'GraphQL: Resource not accessible by personal access token (enablePullRequestAutoMerge)',
    'HTTP 401: Bad credentials (https://api.github.com/graphql)',
    'HTTP 403: Must have admin rights to Repository.',
  ])('reads %j as GitHub refusing the token', (stderr) => {
    const gh = fakeGh({ 'pr view': JSON.stringify(PR) }, []);
    expect(() =>
      enable(env, gh, {
        merge: () => {
          throw Object.assign(new Error('Command failed'), { stderr });
        },
      }),
    ).toThrow(MergeTokenError);
  });

  it('leaves auto-merge alone once it was ever set', () => {
    const calls: string[][] = [];
    const gh = fakeGh(
      {
        'pr view': JSON.stringify(PR),
        'api repos/jbhirsh/sift/issues/208/timeline': 'auto_merge_enabled\nauto_merge_disabled\n',
      },
      calls,
    );
    expect(enable(env, gh)).toMatch(/set on it before/);
    expect(calls.some((args) => args[1] === 'merge')).toBe(false);
  });

  it("finds the PR by the run's branch when the run names none", () => {
    const calls: string[][] = [];
    const gh = fakeGh({ 'pr list': '7\n', 'pr view': JSON.stringify(PR) }, calls);
    expect(enable({ GITHUB_REPOSITORY: 'jbhirsh/sift', HEAD_BRANCH: PR.headRefName }, gh)).toBe(
      '#7: turning auto-merge on',
    );
    expect(calls[0]).toEqual(expect.arrayContaining(['--head', PR.headRefName]));
  });

  it('does nothing without a PR, and needs the repository', () => {
    expect(enable({ GITHUB_REPOSITORY: 'a/b' }, () => '')).toBe('no open PR for this run');
    expect(enable({ GITHUB_REPOSITORY: 'a/b', HEAD_BRANCH: 'x' }, () => '\n')).toBe('no open PR for this run');
    expect(() => enable({}, () => '')).toThrow(/GITHUB_REPOSITORY/);
  });
});

/** The statuses GitHub lists for a commit: the verdict saying `description`, or none. */
const statuses = (description: string, login = 'github-actions[bot]', context = 'Visual changes') =>
  JSON.stringify(description ? [{ id: 1, context, description, creator: { login } }] : []);

describe('the visual review gate', () => {
  const env = { GITHUB_REPOSITORY: 'jbhirsh/sift', PR_NUMBER: '208' };
  const HEAD = 'c'.repeat(40);
  const config = Buffer.from(JSON.stringify({ 'visual-review': {} })).toString('base64');

  /** @param description what `Visual changes` says on the head */
  const gh = (description: string, login?: string, context?: string) => {
    const calls: string[][] = [];
    const run = (args: string[]) => {
      calls.push(args);
      if (args[0] === 'pr' && args[1] === 'view') {
        return JSON.stringify({ ...PR, headRefOid: HEAD });
      }
      if (args[1] === 'repos/jbhirsh/sift/contents/.github/ci.json') return config;
      if (args[1]?.includes('/rules/branches/')) return '[]';
      if (args[1]?.startsWith(`repos/${env.GITHUB_REPOSITORY}/commits/${HEAD}/statuses`)) {
        return statuses(description, login, context);
      }
      return '';
    };
    return { run, calls };
  };

  it('reads the verdict under its new name too (ci#465)', () => {
    const { run, calls } = gh('No visual changes', undefined, 'PR / Visual changes');
    expect(enable(env, run)).toBe('#208: turning auto-merge on');
    expect(calls.some((a) => a[1] === 'merge')).toBe(true);
  });

  it('turns auto-merge on once Visual changes finds no change', () => {
    for (const ok of ['No visual changes', 'No screens taken']) {
      const { run, calls } = gh(ok);
      expect(enable(env, run)).toBe('#208: turning auto-merge on');
      expect(calls.some((a) => a[1] === 'merge')).toBe(true);
    }
  });

  it('waits for the status, and leaves a changed screen to a person', () => {
    const waiting = gh('');
    expect(enable(env, waiting.run)).toMatch(/waiting for Visual changes/);
    expect(waiting.calls.some((a) => a[1] === 'merge')).toBe(false);
    const changed = gh('3 screens changed: see the table [vr:abcdef12@1]');
    expect(enable(env, changed.run)).toMatch(/a person merges it/);
  });

  it('is off in a repository with no .github/ci.json, and rethrows other errors', () => {
    const missing = (args: string[]) => {
      if (args[0] === 'pr' && args[1] === 'view') return JSON.stringify({ ...PR, headRefOid: HEAD });
      if (args[1]?.endsWith('/contents/.github/ci.json')) {
        throw Object.assign(new Error('gh: Not Found (HTTP 404)'), { stderr: '' });
      }
      return '';
    };
    expect(enable(env, missing)).toBe('#208: turning auto-merge on');
    const broken = (args: string[]) => {
      if (args[0] === 'pr' && args[1] === 'view') return JSON.stringify({ ...PR, headRefOid: HEAD });
      if (args[1]?.endsWith('/contents/.github/ci.json')) throw new Error('HTTP 502');
      return '';
    };
    expect(() => enable(env, broken)).toThrow(/502/);
  });

  it('reads a 404 from its text, and any other error as an error', () => {
    const failing =
      (message: string, stderr = '') =>
      (args: string[]) => {
        if (args[0] === 'pr' && args[1] === 'view') {
          return JSON.stringify({ ...PR, headRefOid: HEAD });
        }
        if (args[1]?.endsWith('/contents/.github/ci.json')) {
          throw Object.assign(new Error(message), { stderr });
        }
        return '';
      };
    expect(enable(env, failing('Command failed', 'HTTP 404'))).toBe('#208: turning auto-merge on');
    expect(enable(env, failing('Command failed', 'Not Found'))).toBe('#208: turning auto-merge on');
    expect(() => enable(env, failing('Command failed', 'HTTP 4040'))).toThrow(/Command failed/);
  });

  it('takes no visual review from an empty or other settings file', () => {
    for (const content of ['', Buffer.from(JSON.stringify({ other: 1 })).toString('base64')]) {
      const run = (args: string[]) => {
        if (args[0] === 'pr' && args[1] === 'view') {
          return JSON.stringify({ ...PR, headRefOid: HEAD });
        }
        return args[1]?.endsWith('/contents/.github/ci.json') ? content : '';
      };
      expect(enable(env, run)).toBe('#208: turning auto-merge on');
    }
    for (const json of ['null', '"text"']) {
      const run = (args: string[]) => {
        if (args[0] === 'pr' && args[1] === 'view') {
          return JSON.stringify({ ...PR, headRefOid: HEAD });
        }
        return args[1]?.endsWith('/contents/.github/ci.json') ? Buffer.from(json).toString('base64') : '';
      };
      expect(enable(env, run)).toBe('#208: turning auto-merge on');
    }
  });

  it("trusts only the Actions token's Visual changes status", () => {
    const { run } = gh('No visual changes', 'someone');
    expect(enable(env, run)).toMatch(/waiting for Visual changes/);
  });

  it('is off in an app without visual review', () => {
    expect(decide(PR, [], undefined).enable).toBe(true);
  });
});

describe('the weekly audit’s autofix PR (ci#307)', () => {
  const AUTOFIX = {
    state: 'OPEN',
    author: { login: 'jbhirsh' },
    headRefName: 'autofix/audit-knip-1',
    autoMergeRequest: null,
    headRefOid: 'abc',
    isDraft: false,
    isCrossRepository: false,
    labels: [{ name: 'autofix-audit-knip' }],
  };
  const env = { GITHUB_REPOSITORY: 'jbhirsh/app', PR_NUMBER: '7' };
  const run = (name: string, conclusion: string | null, started = '2026-12-15T01:00:00Z') => ({
    name,
    status: conclusion === null ? 'in_progress' : 'completed',
    conclusion,
    started_at: started,
  });
  const lines = (runs: object[]) => runs.map((r) => JSON.stringify(r)).join('\n');

  it('is let through in place of Dependabot’s author and branch tests', () => {
    expect(decide(AUTOFIX, [], undefined, true).enable).toBe(true);
    expect(decide(AUTOFIX, [], undefined, false).reason).toBe('not a Dependabot PR');
  });

  it('is the audit’s only with its branch, its label and a head in this repository', () => {
    expect(isAutofix(AUTOFIX, 'jbhirsh/app')).toBe(true);
    expect(isAutofix({ ...AUTOFIX, labels: [] }, 'jbhirsh/app')).toBe(false);
    expect(isAutofix({ ...AUTOFIX, isCrossRepository: true }, 'jbhirsh/app')).toBe(false);
    expect(isAutofix({ ...AUTOFIX, headRefName: 'feature/x' }, 'jbhirsh/app')).toBe(false);
  });

  it('still waits for Visual changes to find no change', () => {
    const gh = fakeGh({ 'pr view': JSON.stringify(AUTOFIX) }, []);
    // No .github/ci.json answer, so no visual review: it goes on.
    expect(enable(env, gh)).toBe('#7: turning auto-merge on');
  });

  describe('draftStep', () => {
    it('waits while a check is running or failed', () => {
      expect(draftStep([run('CI', null)], null)).toMatchObject({ step: 'wait' });
      expect(draftStep([run('CI', 'failure')], null)).toMatchObject({
        step: 'wait',
        reason: expect.stringContaining('CI fixer') as unknown,
      });
    });

    it('counts only the latest run of each check', () => {
      const runs = [run('CI', 'failure', '2026-12-15T01:00:00Z'), run('CI', 'success', '2026-12-15T02:00:00Z')];
      expect(draftStep(runs, null).step).toBe('label');
      expect(draftStep([...runs].reverse(), null).step).toBe('label');
    });

    it('asks for the review once the checks pass, then waits for it, then is ready', () => {
      const passed = [run('CI', 'success'), run('Claude Review', 'success', '2026-12-15T01:00:00Z')];
      expect(draftStep(passed, null).step).toBe('label');
      // The review shown is from before the label: that push's skipped run.
      expect(draftStep(passed, '2026-12-15T03:00:00Z').step).toBe('wait');
      expect(draftStep([run('CI', 'success')], '2026-12-15T03:00:00Z').step).toBe('wait');
      expect(draftStep(passed, '2026-12-15T00:30:00Z').step).toBe('ready');
    });

    it('names what it waits for', () => {
      expect(draftStep([run('CI', null), run('E2E', 'success')], null).reason).toBe('checks still running: CI');
      expect(draftStep([run('CI', 'failure'), run('E2E', 'timed_out')], null).reason).toBe(
        'checks failed: CI, E2E (the CI fixer takes them)',
      );
    });

    it('takes the worse of two runs that started together, and the review that started with the label as its own', () => {
      const same = '2026-12-15T01:00:00Z';
      const both = [run('CI', 'success', same), run('CI', 'failure', same)];
      expect(draftStep(both, null).step).toBe('wait');
      expect(draftStep([...both].reverse(), null).step).toBe('wait');
      expect(draftStep([run('CI', 'success'), run('Claude Review', 'success', same)], same).step).toBe('ready');
    });

    it('does not wait on what the CI fixer leaves alone, or on a run that was cancelled', () => {
      const runs = [
        run('CI', 'success'),
        run('Description Check', 'failure'),
        run('PR description', 'failure'),
        run('Claude Review', 'failure'),
        run('E2E', 'cancelled'),
      ];
      expect(draftStep(runs, null).step).toBe('label');
    });

    it('judges nothing before a check besides the review has started', () => {
      expect(draftStep([], null)).toMatchObject({ step: 'wait' });
      expect(draftStep([run('Claude Review', 'success')], null).step).toBe('wait');
    });

    it('asks again for a review that skipped this head, as the label stays on across pushes', () => {
      const runs = [run('CI', 'success'), run('Claude Review', 'skipped', '2026-12-15T05:00:00Z')];
      expect(draftStep(runs, '2026-12-15T03:00:00Z')).toMatchObject({
        step: 'label',
        reason: expect.stringContaining('skipped this head') as unknown,
      });
    });

    it('lets skipped and neutral checks through', () => {
      const runs = [run('a', 'skipped'), run('b', 'neutral'), run('CI', 'success')];
      expect(draftStep(runs, null).step).toBe('label');
    });
  });

  describe('enable on a draft', () => {
    const draft = { ...AUTOFIX, isDraft: true };
    const checks = (runs: object[], labelled = '') => ({
      'pr view': JSON.stringify(draft),
      'api repos/jbhirsh/app/commits/abc/check-runs': lines(runs),
      'api repos/jbhirsh/app/issues/7/timeline': labelled,
    });

    it('labels it with BOT_PR_TOKEN once the draft checks pass, off then on, and goes no further', () => {
      const calls: string[][] = [];
      const merged: string[][] = [];
      const gh = fakeGh(checks([run('CI', 'success')]), calls);
      const merge = (args: string[]) => (merged.push(args), '');
      expect(enable(env, gh, { merge })).toMatch(/^#7: asking for Claude Review/);
      expect(merged).toEqual([
        ['api', '-X', 'DELETE', 'repos/jbhirsh/app/issues/7/labels/claude-review'],
        ['api', '-X', 'POST', 'repos/jbhirsh/app/issues/7/labels', '-f', 'labels[]=claude-review'],
      ]);
    });

    it('still puts the label on when it was not on to take off', () => {
      const merged: string[][] = [];
      const gh = fakeGh(checks([run('CI', 'success')]), []);
      const merge = (args: string[]) => {
        merged.push(args);
        if (args[2] === 'DELETE') throw new Error('404');
        return '';
      };
      expect(enable(env, gh, { merge })).toMatch(/^#7: asking for Claude Review/);
      expect(merged.at(-1)?.[2]).toBe('POST');
    });

    it('refuses without BOT_PR_TOKEN, as the Actions token’s label and ready mark start no workflow', () => {
      const gh = fakeGh(checks([run('CI', 'success')]), []);
      expect(() => enable(env, gh)).toThrow(MergeTokenError);
      // Waiting needs no token.
      expect(enable(env, fakeGh(checks([run('CI', null)]), []))).toMatch(/still running/);
    });

    it('waits, touching nothing, while a check runs', () => {
      const merged: string[][] = [];
      const gh = fakeGh(checks([run('CI', null)]), []);
      expect(enable(env, gh, { merge: (a) => (merged.push(a), '') })).toMatch(/still running/);
      expect(merged).toEqual([]);
    });

    it('reads every check line and the last time the label went on', () => {
      const merged: string[][] = [];
      const gh = fakeGh(
        {
          'pr view': JSON.stringify(draft),
          'api repos/jbhirsh/app/commits/abc/check-runs': `${lines([
            run('CI', 'success'),
            run('Claude Review', 'success', '2026-12-15T04:00:00Z'),
          ])}\n`,
          'api repos/jbhirsh/app/issues/7/timeline': '2026-12-15T01:00:00Z\n2026-12-15T03:00:00Z\n',
        },
        [],
      );
      expect(enable(env, gh, { merge: (a) => (merged.push(a), '') })).toBe('#7: turning auto-merge on');
      expect(merged[0]?.slice(0, 2)).toEqual(['pr', 'ready']);
    });

    it('marks it ready, then turns auto-merge on, once the review it asked for passed', () => {
      const merged: string[][] = [];
      const gh = fakeGh(
        checks([run('CI', 'success'), run('Claude Review', 'success', '2026-12-15T04:00:00Z')], '2026-12-15T03:00:00Z'),
        [],
      );
      expect(enable(env, gh, { merge: (a) => (merged.push(a), '') })).toBe('#7: turning auto-merge on');
      expect(merged.map((a) => a.slice(0, 2))).toEqual([
        ['pr', 'ready'],
        ['pr', 'merge'],
      ]);
    });
  });
});
