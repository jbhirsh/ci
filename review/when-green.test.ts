import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import type { Api } from '../lib/comment.ts';
import { runAsScript } from '../lib/test-script.ts';
import { RAN_TITLE, ranMessage } from './history.ts';
import { statusPasses, waitsOn, whenGreen } from './when-green.ts';

const REVIEW = '.github/workflows/claude-review.yml';
const run = (over: object = {}) => ({
  id: 1,
  path: '.github/workflows/ci.yml',
  event: 'pull_request',
  status: 'completed',
  run_attempt: 1,
  ...over,
});
const check = (name: string, conclusion: string | null = 'success', over: object = {}) => ({
  id: 1,
  name,
  status: conclusion === null ? 'in_progress' : 'completed',
  conclusion,
  app: { slug: 'github-actions' },
  ...over,
});
const status = (context: string, state = 'success', description = '') => ({ context, state, description });
const tick = '2 screens changed: tick "Screens approved" in the Checklist';

describe('statusPasses', () => {
  it('reads a tick wait of any count, only from the start of the description', () => {
    const waits = (description: string) => statusPasses(status('Visual changes', 'failure', description));
    for (const count of ['1 screen', '12 screens'])
      expect(waits(`${count} changed: tick "Screens approved"`)).toBe(true);
    for (const count of ['1 new exception', '10 new exceptions']) {
      expect(waits(`${count}: tick "New exceptions approved"`)).toBe(true);
    }
    expect(waits('a has no GIF; 1 new exception: tick "New exceptions approved"')).toBe(false);
  });
  it('takes a success, or a screen check that only waits for the tick', () => {
    expect(statusPasses(status('Vercel'))).toBe(true);
    for (const state of ['failure', 'pending']) {
      expect(statusPasses(status('Visual changes', state, tick))).toBe(true);
      expect(statusPasses(status('PR / Visual changes', state, tick))).toBe(true);
      expect(statusPasses(status('Vercel', state, tick))).toBe(false);
    }
    expect(statusPasses(status('Visual changes', 'failure', 'No screenshots: shots failed'))).toBe(false);
    expect(statusPasses({ context: 'Visual changes', state: 'failure', description: null })).toBe(false);
  });
});

describe('waitsOn', () => {
  it('is null when every counted run, check and status passed', () => {
    const runs = [
      run(),
      run({ id: 2, path: REVIEW, status: 'in_progress' }),
      run({ id: 3, event: 'dynamic', status: 'in_progress' }),
    ];
    const checks = [
      check('Lint', 'success'),
      check('Eval', 'skipped'),
      check('Note', 'neutral'),
      check('Claude Review', 'failure'),
      check('CodeQL', 'failure', { app: { slug: 'github-advanced-security' } }),
      check('Analyze', null, { details_url: 'https://github.com/o/r/actions/runs/3/job/9' }),
    ];
    expect(waitsOn(runs, checks, [status('Vercel')], ['Lint', 'Vercel', 'Claude Review', 'Visual changes'])).toBeNull();
  });
  it('waits for a running workflow, a red check or status, and a required one yet to report', () => {
    expect(waitsOn([run({ status: 'queued' })], [], [], [])).toContain('ci.yml');
    expect(waitsOn([], [check('Lint', 'failure')], [], [])).toContain('"Lint"');
    expect(waitsOn([], [check('Lint', null)], [], [])).toContain('"Lint"');
    expect(waitsOn([], [], [status('Vercel', 'pending')], [])).toContain('"Vercel"');
    expect(waitsOn([], [], [], ['API smoke test'])).toContain('API smoke test');
  });
  it('keeps two workflows’ checks of one name apart', () => {
    const at = (runId: number) => ({ details_url: `https://github.com/o/r/actions/runs/${runId}/job/1` });
    const runs = [run({ id: 1 }), run({ id: 2, path: '.github/workflows/pr.yml' })];
    const checks = [check('Scope', 'failure', at(1)), check('Scope', 'success', { id: 2, ...at(2) })];
    expect(waitsOn(runs, checks, [], [])).toContain('"Scope"');
  });
  it('takes a wait for new exceptions too', () => {
    const description = '2 new exceptions: tick "New exceptions approved" once you\'ve looked';
    expect(statusPasses(status('Visual changes', 'failure', description))).toBe(true);
  });
  it('waits for a check that is not completed, and reads one with no app', () => {
    const odd = check('Odd', 'success', { status: 'in_progress' });
    expect(waitsOn([], [odd], [], [])).toContain('"Odd"');
    expect(waitsOn([], [check('Bare', 'success', { app: undefined })], [], [])).toBeNull();
  });
  it('judges the newest check of each name', () => {
    const old = check('Description Check', 'cancelled');
    expect(waitsOn([], [check('Description Check', 'success', { id: 2 }), old], [], [])).toBeNull();
    expect(waitsOn([], [old, check('Description Check', 'failure', { id: 2 })], [], [])).toContain('Description');
  });
});

type World = {
  rules?: object[];
  pulls?: object[];
  runs?: object[];
  checks?: object[];
  statuses?: object[];
  workflow?: string;
  every?: string;
  now?: object;
  reviewed?: boolean;
  rerun?: () => void;
};
const pull = (over: object = {}) => ({
  number: 7,
  draft: true,
  state: 'open',
  head: { ref: 'feat', sha: 'abc', repo: { full_name: 'o/r' } },
  base: { ref: 'main' },
  ...over,
});

function world(w: World = {}) {
  const posted: string[] = [];
  const read: string[] = [];
  const asApp: string[] = [];
  const api: Api = (method, route, _body, options) => {
    if (method === 'GET') read.push(route);
    if (method === 'GET' && options?.token === 'app') asApp.push(route);
    if (method === 'POST') {
      posted.push(`${route} ${options?.token}`);
      w.rerun?.();
      return null;
    }
    if (route.includes('/pulls?')) return w.pulls ?? [pull()];
    if (route.includes('/pulls/')) return w.now ?? pull();
    if (route.includes('/rules/')) {
      return (
        w.rules ?? [
          { type: 'deletion' },
          { type: 'required_status_checks', parameters: { required_status_checks: [{ context: 'Lint' }] } },
        ]
      );
    }
    if (route.includes('/actions/runs?')) return { workflow_runs: w.runs ?? [run({ id: 5, path: REVIEW }), run()] };
    if (route.includes('check_name=')) {
      const did = { id: 9, conclusion: 'success', app: { slug: 'github-actions' }, output: { annotations_count: 1 } };
      return { check_runs: w.reviewed ? [did] : [] };
    }
    if (route.includes('/annotations')) return [{ title: RAN_TITLE, message: ranMessage(7, 'main') }];
    if (route.includes('/check-runs?')) return { check_runs: w.checks ?? [check('Lint')] };
    return { statuses: w.statuses ?? [] };
  };
  const env = { GITHUB_REPOSITORY: 'o/r', SHA: 'abc', APP_TOKEN: 'app', WORKFLOW: w.workflow, EVERY_DRAFT: w.every };
  const go = () => whenGreen(env, api);
  return { go, posted, read, asApp };
}

describe('whenGreen', () => {
  it('goes on to the next draft when one fails', () => {
    let calls = 0;
    const { go, posted } = world({
      pulls: [pull(), pull({ number: 8 })],
      rerun: () => {
        calls += 1;
        if (calls === 1) throw new Error('HTTP 500');
      },
    });
    expect(go).toThrow('HTTP 500');
    expect(posted).toHaveLength(2);
  });
  it('re-runs the first review run of a green draft, as the app', () => {
    const { go, posted } = world({ runs: [run({ id: 6, path: REVIEW }), run({ id: 5, path: REVIEW }), run()] });
    expect(go()).toEqual(['#7: every other check passed, so its review is starting.']);
    expect(posted).toEqual(['repos/o/r/actions/runs/5/rerun app']);
  });
  it('reads Actions as the app, and the rest as the job, whose limit is shared', () => {
    const { go, read, asApp } = world();
    go();
    expect(asApp).toEqual(read.filter((r) => r.includes('/actions/')));
    expect(asApp).toHaveLength(1);
  });
  it('looks at every draft for a commit that heads no PR', () => {
    const other = pull({ head: { ref: 'feat', sha: 'zzz', repo: { full_name: 'o/r' } } });
    const { go, posted } = world({ pulls: [other], now: other });
    expect(go()[0]).toContain('starting');
    expect(posted).toHaveLength(1);
  });
  it('leaves the audit’s autofix draft to its label, and takes any other labelled draft', () => {
    const head = { ref: 'autofix/audit-knip', sha: 'abc', repo: { full_name: 'o/r' } };
    const audit = pull({ head, labels: [{ name: 'autofix-audit-knip' }] });
    expect(world({ pulls: [audit] }).go()).toEqual(['No draft to review.']);
    for (const p of [pull({ head }), pull({ labels: [{ name: 'autofix-audit-knip' }] })]) {
      expect(world({ pulls: [p], now: p }).go()[0]).toContain('starting');
    }
  });
  it('does nothing for a ready PR or a fork’s draft', () => {
    for (const p of [pull({ draft: false }), pull({ head: { ref: 'feat', sha: 'abc', repo: { full_name: 'x/r' } } })]) {
      expect(world({ pulls: [p] }).go()).toEqual(['No draft to review.']);
    }
  });
  it.each([
    ['no review run', { runs: [run()] }],
    ['still going', { runs: [run({ path: REVIEW, status: 'in_progress' })] }],
    ['already re-run', { runs: [run({ path: REVIEW, run_attempt: 2 })] }],
    ['waiting for the check "Lint"', { checks: [check('Lint', 'failure')] }],
    ['already had a review', { reviewed: true }],
    ['it changed', { now: pull({ draft: false }) }],
    ['it changed', { now: pull({ state: 'closed' }) }],
    ['it changed', { now: pull({ head: { ref: 'feat', sha: 'new', repo: { full_name: 'o/r' } } }) }],
  ] as [string, World][])('says %s and re-runs nothing', (why, w) => {
    const { go, posted } = world(w);
    expect(go()[0]).toContain(why);
    expect(posted).toEqual([]);
  });
  it('reads a draft’s statuses first, and no further past a red one', () => {
    const { go, read } = world({ statuses: [status('Visual Shots (Playwright)', 'pending')] });
    expect(go()).toEqual(['#7: waiting for the status "Visual Shots (Playwright)".']);
    expect(read.filter((r) => /actions\/runs|check-runs/.test(r))).toEqual([]);
  });
  // A screenshot run's old row stays pending once the branch rule drops it: nothing ends it.
  it.each(['Screenshots: P1 done · P2 done', 'Screenshots: taking them', 'P1 done · P2 9/10', 'P12 3/10'])(
    'passes over an unrequired old screenshot row left at "%s"',
    (description) => {
      const { go, posted } = world({ statuses: [status('Visual Shots (Playwright)', 'pending', description)] });
      expect(go()[0]).toContain('starting');
      expect(posted).toHaveLength(1);
    },
  );
  it.each([
    ['the rule requires it', 'Lint', 'pending', 'Screenshots: taking them'],
    ['it is the verdict’s row', 'PR / Visual changes', 'pending', 'Screenshots: taking them'],
    ['it is the verdict’s old name', 'Visual changes', 'pending', 'Screenshots: taking them'],
    ['the run failed', 'Visual Shots (Playwright)', 'failure', 'Screenshots: the run failed'],
    ['it says something else', 'Vercel', 'pending', 'Building P1 of 2'],
  ])('still waits for a screenshot row when %s', (_why, context, state, description) => {
    const { go, posted } = world({ statuses: [status(context, state, description)] });
    expect(go()).toEqual([`#7: waiting for the status "${context}".`]);
    expect(posted).toEqual([]);
  });
  const rule = (integration_id?: number) => [
    {
      type: 'required_status_checks',
      parameters: { required_status_checks: [{ context: 'Visual changes', integration_id }] },
    },
  ];
  const passed = [status('Visual changes')];
  it('leaves a finished visual review to its status, where the CI app posts it', () => {
    const { go, posted, read } = world({ workflow: 'Visual review', rules: rule(99) });
    expect(go()[0]).toContain('its status wakes this');
    expect(posted).toEqual([]);
    expect(read).toHaveLength(1);
  });
  it('still reviews that draft when the status arrives', () => {
    const { go, posted } = world({ rules: rule(99), statuses: passed });
    expect(go()[0]).toContain('starting');
    expect(posted).toHaveLength(1);
  });
  it.each([15368, undefined])('reviews after a visual review whose status wakes nothing (app %s)', (app) => {
    const { go, posted } = world({ workflow: 'Visual review', rules: rule(app), statuses: passed });
    expect(go()[0]).toContain('starting');
    expect(posted).toHaveLength(1);
  });
  it('looks at every draft when asked, whatever commit woke it', () => {
    const other = pull({ number: 8, head: { ref: 'feat', sha: 'zzz', repo: { full_name: 'o/r' } } });
    const { go } = world({ pulls: [pull(), other], every: 'true' });
    expect(go().map((line) => line.split(':')[0])).toEqual(['#7', '#8']);
    expect(world({ pulls: [pull(), other], every: 'false' }).go()).toHaveLength(1);
  });
  it('looks after a visual review too when asked for every draft, as it may have replaced another run', () => {
    const { go, posted } = world({ workflow: 'Visual review', rules: rule(99), statuses: passed, every: 'true' });
    expect(go()[0]).toContain('starting');
    expect(posted).toHaveLength(1);
  });
  it('lets another job’s re-run be, and fails on any other refusal', () => {
    const refuse = (stderr: string) => () => {
      throw Object.assign(new Error('gh'), { stderr });
    };
    expect(world({ rerun: refuse('This workflow is already running') }).go()[0]).toContain('already starting');
    expect(world({ rerun: refuse('created over a month ago') }).go()[0]).toContain('too old');
    expect(world({ rerun: refuse('HTTP 403') }).go).toThrow('#7');
  });
  it('needs the repository, commit and app token', () => {
    const env = { GITHUB_REPOSITORY: 'o/r', SHA: 'abc', APP_TOKEN: 'app' };
    for (const name of Object.keys(env)) {
      expect(() => whenGreen({ ...env, [name]: '' }, () => [])).toThrow('must be set');
    }
  });
  it('waits for exactly what the status check rules require', () => {
    const requiring = (context: string) => ({ required_status_checks: [{ context }] });
    const rules = [
      { type: 'other', parameters: requiring('Not required') },
      { type: 'deletion' },
      { type: 'required_status_checks' },
      { type: 'required_status_checks', parameters: requiring('API smoke test') },
    ];
    expect(world({ rules }).go()[0]).toBe('#7: waiting for the required check "API smoke test" to report.');
    expect(world({ rules: rules.slice(0, 3) }).go()[0]).toContain('starting');
  });
  it('looks only at the draft the commit heads, and passes over a deleted fork', () => {
    const other = pull({ number: 8, head: { ref: 'feat', sha: 'zzz', repo: { full_name: 'o/r' } } });
    expect(world({ pulls: [pull(), other] }).go()).toEqual([expect.stringContaining('#7:')]);
    const gone = pull({ number: 9, head: { ref: 'feat', sha: 'abc', repo: null } });
    expect(world({ pulls: [gone] }).go()).toEqual(['No draft to review.']);
  });
  it('re-runs the oldest pull_request run of the review, whatever order they come in', () => {
    const runs = [
      run({ id: 4, path: REVIEW, event: 'workflow_dispatch' }),
      run({ id: 5, path: REVIEW }),
      run({ id: 6, path: REVIEW }),
      run(),
    ];
    const { go, posted } = world({ runs });
    go();
    expect(posted).toEqual(['repos/o/r/actions/runs/5/rerun app']);
  });
  it('waits while any one review run is going', () => {
    const runs = [run({ id: 5, path: REVIEW }), run({ id: 6, path: REVIEW, status: 'queued' })];
    expect(world({ runs }).go()[0]).toContain('still going');
  });
});

describe('when-green.ts as a script', () => {
  it('runs on its environment', async () => {
    const file = fileURLToPath(new URL('./when-green.ts', import.meta.url));
    await expect(runAsScript(file, [], {})).rejects.toThrow('must be set');
  });
});
