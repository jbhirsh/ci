import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { pushing, rebaseReason, run } from './hook.ts';
import { needlessRebase, placeless } from './rebase.ts';

const OLD = 'b'.repeat(40);
const DIFF = (line: number, blob: string) =>
  `diff --git a/a.ts b/a.ts\nindex ${blob} 100644\n--- a/a.ts\n+++ b/a.ts\n@@ -${line} +${line} @@ f\n+x\n`;

type Setup = {
  base?: string;
  pull?: boolean;
  /** where HEAD left main; the PR's head left it at m1 */
  from?: string;
  diff?: string;
  conflict?: boolean;
  /** a commit alone conflicts, though the whole diff doesn't */
  replayConflict?: boolean;
  messages?: string;
  runs?: (string | null)[];
  statuses?: { context: string; state: string; description: string | null }[];
  strict?: boolean;
  offline?: boolean;
};

function fakes(o: Setup = {}) {
  const sh = (_: string, args: string[]) => {
    const key = args.join(' ');
    const answers: Record<string, string> = {
      'fetch --quiet origin main': '',
      [`merge-base origin/main ${OLD}`]: 'm1\n',
      'merge-base origin/main HEAD': `${o.from ?? 'm2'}\n`,
      [`diff -M --binary origin/main...${OLD}`]: DIFF(1, 'aa..bb'),
      'diff -M --binary origin/main...HEAD': o.diff ?? DIFF(9, 'cc..dd'),
      'rev-parse --abbrev-ref HEAD': 'feature\n',
      'config --get remote.origin.url': 'https://github.com/o/r.git\n',
      [`log --no-merges --format=%B%x00 origin/main..${OLD}`]: 'Add x\n\0',
      'log --no-merges --format=%B%x00 origin/main..HEAD': o.messages ?? 'Add x\n\0',
      [`rev-list --reverse --no-merges origin/main..${OLD}`]: 'c1\nc2\n',
      'merge-tree --write-tree --merge-base=c1^ origin/main c1': 't1\n',
      'commit-tree t1 -p origin/main -m replay': 'r1\n',
      ...(o.replayConflict ? {} : { 'merge-tree --write-tree --merge-base=c2^ r1 c2': 't2\n' }),
      'commit-tree t2 -p r1 -m replay': 'r2\n',
      ...(o.conflict ? {} : { [`merge-tree --write-tree origin/main ${OLD}`]: 'tree\n' }),
    };
    if (!(key in answers)) throw new Error(`git ${key}`);
    return answers[key];
  };
  const api = (_: string, route: string) => {
    if (o.offline) throw new Error('offline');
    const at = (path: string) => route.startsWith(`repos/o/r/${path}`);
    if (at('pulls?')) {
      return o.pull === false
        ? []
        : [{ number: 7, base: { ref: o.base ?? 'main' }, head: { sha: OLD }, user: { login: 'j' } }];
    }
    if (at(`commits/${OLD}/check-runs?filter=latest&`)) {
      return { check_runs: (o.runs ?? ['success', null, 'skipped']).map((conclusion) => ({ conclusion })) };
    }
    if (at(`commits/${OLD}/status?`)) return { statuses: o.statuses ?? [] };
    if (at('rules/branches/main?')) {
      return [{}, { parameters: { strict_required_status_checks_policy: o.strict ?? false } }];
    }
    throw new Error(route);
  };
  return { sh, api };
}

const push = (o: Setup = {}) => needlessRebase(fakes(o), 'o/r', 'feature');

describe('needlessRebase', () => {
  it('refuses a push that only moves the PR onto a newer main, and says what to do', () => {
    const why = push();
    expect(why).toMatch(/^This push only moves #7 onto a newer main\./);
    expect(why).toContain(`git reset --keep ${OLD}`);
    expect(why).toContain("git -c rebase.reason='needs the crawl fix from ci#561' push --force-with-lease");
  });

  it('refuses it too while the PR only waits for the owner’s tick', () => {
    const tick = (context: string) => ({
      context,
      state: 'failure',
      description: '1 screen changed: tick "Screens approved" in the Checklist once you\'ve looked at them',
    });
    expect(push({ statuses: [tick('PR / Visual changes'), tick('Visual changes')] })).not.toBeNull();
    expect(push({ statuses: [{ context: 'x', state: 'success', description: null }] })).not.toBeNull();
    // Only that row's tick is the owner's.
    expect(push({ statuses: [tick('Another')] })).toBeNull();
  });

  it.each<[string, Setup]>([
    ['with no PR', { pull: false }],
    ['of a stacked PR', { base: 'below' }],
    ['that brings in none of main', { from: 'm1' }],
    ['that changes the PR', { diff: DIFF(9, 'cc..dd').replace('+x', '+y') }],
    ['for a conflict', { conflict: true }],
    ['for a conflict in one commit', { replayConflict: true }],
    ['that rewords or squashes its commits', { messages: 'Add x, better\n\0' }],
    ['when a check failed', { runs: ['success', 'failure'] }],
    ['when a check timed out', { runs: ['timed_out'] }],
    ['when a check never started', { runs: ['startup_failure'] }],
    ['when a status failed', { statuses: [{ context: 'Vercel', state: 'failure', description: null }] }],
    ['when a status broke', { statuses: [{ context: 'Vercel', state: 'error', description: 'x' }] }],
    [
      "when main's pictures are missing",
      {
        statuses: [{ context: 'PR / Visual changes', state: 'failure', description: 'Main has no screenshots of b' }],
      },
    ],
    ["when main's rule wants the branch up to date", { strict: true }],
    ["when GitHub can't be asked", { offline: true }],
  ])('lets a push go %s', (_, setup) => {
    expect(push(setup)).toBeNull();
  });
});

describe('placeless', () => {
  it('drops blob names and places, and nothing a line of code holds', async () => {
    expect(placeless(DIFF(1, 'aa..bb'))).toBe('diff --git a/a.ts b/a.ts\n--- a/a.ts\n+++ b/a.ts\n@@\n+x\n');
    const line = fc.tuple(fc.constantFrom(' ', '+', '-'), fc.string()).map(([mark, text]) => mark + text);
    await fc.assert(
      fc.property(fc.array(line), (lines) => {
        const text = lines.join('\n');
        expect(placeless(text)).toBe(text);
      }),
    );
  });
});

describe('rebaseReason', () => {
  it('reads the reason a push gives', () => {
    expect(rebaseReason("git -c rebase.reason='needs ci#561' push --force-with-lease")).toBe('needs ci#561');
    expect(rebaseReason('cd /x && git -C /y -c a.b=c -c rebase.reason=ci#561 push origin HEAD')).toBe('ci#561');
  });

  it('lets a reason name any git word', async () => {
    const command = "git -c rebase.reason='needs merge of ci#561' push";
    const deps = { ...fakes(), read: () => null };
    expect(pushing(command, deps)).toEqual({ moves: false, toPr: true });
    expect(pushing(`git merge x && ${command}`, deps)).toEqual({ moves: true, toPr: true });
    expect(pushing('git -c  rebase.reason="needs reset" push', deps)?.moves).toBe(false);
  });

  it('knows a push that lands on another branch than the PR’s', () => {
    const deps = { ...fakes(), read: () => null };
    for (const to of ['feature:feature-v2', 'HEAD:refs/heads/feature-v2']) {
      expect(pushing(`git push origin ${to}`, deps)?.toPr).toBe(false);
    }
    for (const to of ['', 'origin feature', 'origin HEAD', 'origin HEAD:feature', 'origin HEAD:refs/heads/feature']) {
      expect(pushing(`git push ${to}`, deps)?.toPr).toBe(true);
    }
  });

  it.each([
    'git push --force-with-lease',
    "git -c rebase.reason='  ' push",
    'git -c rebase.reason=x fetch && git push',
    'git -c other.reason=x push',
    'git push -o rebase.reason=x',
  ])('reads none in %s', (command) => {
    expect(rebaseReason(command)).toBeNull();
  });
});

describe('the hook on a push', () => {
  const ask = async (command: string, o: Setup = {}) => {
    const deps = { ...fakes(o), read: () => null };
    const checked: string[] = [];
    // The preflight's first call, so a push that reaches it is seen.
    const pre = {
      ...deps,
      sh: () => {
        checked.push('preflight');
        throw new Error('ran');
      },
      run: () => ({ status: 0, output: '' }),
      exists: () => false,
      root: '/app',
    };
    const { code } = await run(JSON.stringify({ tool_name: 'Bash', tool_input: { command } }), deps, pre);
    return { code, checked: checked.length > 0 };
  };

  it('stops a needless rebase before the preflight, and lets one with a reason or a change on to it', async () => {
    expect(await ask('git push --force-with-lease')).toEqual({ code: 2, checked: false });
    const reason = "git -c rebase.reason='needs ci#561' push --force-with-lease";
    expect(await ask(reason)).toEqual({ code: 0, checked: true });
    expect(await ask('git push origin feature:other')).toEqual({ code: 0, checked: true });
    expect(await ask('git push', { from: 'm1' })).toEqual({ code: 0, checked: true });
  });
});
