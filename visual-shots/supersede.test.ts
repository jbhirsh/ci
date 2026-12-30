import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { main, needed, shooters, supersede } from './supersede.ts';
import { importOnly, runAsScript } from '../lib/test-script.ts';
import type { Api } from '../lib/comment.ts';

const REPO = 'jbhirsh/BoardGames';
const [A, B, C] = ['a', 'b', 'c'].map((c) => c.repeat(40));
const WORKFLOW = `repos/${REPO}/actions/workflows/visual-shots.yml/runs?`;
const PUSHES = `${WORKFLOW}event=push&branch=main&per_page=50`;
const DISPATCHED = `${WORKFLOW}event=workflow_dispatch&per_page=30`;
const PULLS = `repos/${REPO}/pulls?state=open&per_page=100&page=1`;
const prRuns = (sha: string) => `repos/${REPO}/actions/runs?head_sha=${sha}&event=pull_request&per_page=100&page=1`;
const ENV = { GITHUB_REPOSITORY: REPO, GITHUB_REF_NAME: 'main', GITHUB_RUN_ID: '30' };

afterEach(() => {
  vi.restoreAllMocks();
});

/** An app's checkout, with its visual-review settings unless told otherwise. */
function app(config = true) {
  const root = mkdtempSync(path.join(tmpdir(), 'supersede-test-'));
  mkdirSync(path.join(root, '.github'));
  const review = {
    workflow: 'visual-shots.yml',
    job: 'visual',
    folders: ['shots'],
    columns: [{ label: 'Phone', file: '{state}.png' }],
    mockupPaths: ['src/**'],
  };
  writeFileSync(path.join(root, '.github/ci.json'), JSON.stringify(config ? { 'visual-review': review } : {}));
  mkdirSync(path.join(root, '.github/workflows'));
  writeFileSync(path.join(root, '.github/workflows/e2e.yml'), 'uses: jbhirsh/ci/visual-shots/start@main');
  writeFileSync(path.join(root, '.github/workflows/pr.yml'), 'uses: jbhirsh/ci/visual-shots/status@main');
  return root;
}

const at = (time: string) => `2026-12-25T${time}Z`;
const push = (id: number, sha: string, time: string, status = 'in_progress') => ({
  id,
  event: 'push',
  status,
  head_sha: sha,
  created_at: at(time),
});
/** Main: A, then B at 11:00, then C (this run) at 12:00. */
const MAIN = [push(30, C, '12:00:00', 'queued'), push(20, B, '11:00:00'), push(10, A, '10:00:00')];

type Fake = {
  pushes?: ReturnType<typeof push>[];
  /** open PRs' numbers, each with its runs' times */
  pulls?: Record<number, string[]>;
  dispatched?: { id: number; head_sha: string; display_title: string }[];
  /** the base of each PR's test merge commit, where GitHub has one */
  merged?: Record<number, string>;
  /** the workflow of the PRs' runs */
  from?: string;
  cancel?: (route: string) => unknown;
  /** the commit whose shots each run's are */
  same?: Record<number, string>;
};

const E2E = '.github/workflows/e2e.yml';

/** The fake GitHub, answering only the calls that should be made. */
function github(fake: Fake = {}) {
  const calls: string[] = [];
  const pulls = Object.entries(fake.pulls ?? {});
  const api: Api = (method, route) => {
    calls.push(`${method} ${route}`);
    if (route === PUSHES) return { workflow_runs: fake.pushes ?? MAIN };
    if (route === PULLS)
      return pulls.map(([number]) => ({
        number: Number(number),
        head: { sha: `head${number}` },
        merge_commit_sha: fake.merged?.[Number(number)] ? `merge${number}` : null,
      }));
    for (const [number, base] of Object.entries(fake.merged ?? {})) {
      if (route === `repos/${REPO}/commits/merge${number}`) return { parents: [{ sha: base }] };
    }
    for (const [number, times] of pulls) {
      if (route === prRuns(`head${number}`)) {
        return {
          workflow_runs: times.map((time) => ({ event: 'pull_request', path: fake.from ?? E2E, created_at: at(time) })),
        };
      }
    }
    const kept = /\/runs\/(\d+)\/artifacts\?per_page=100&page=1$/.exec(route);
    if (kept) {
      const sha = fake.same?.[Number(kept[1])];
      return { artifacts: sha ? [{ name: `visual-shots-same-as-${sha}` }] : [] };
    }
    if (route === DISPATCHED) {
      return { workflow_runs: (fake.dispatched ?? []).map((run) => ({ event: 'workflow_dispatch', ...run })) };
    }
    if (method === 'POST' && /\/cancel$/.test(route)) return fake.cancel?.(route) ?? {};
    throw new Error(`no route ${route}`);
  };
  return { api, calls, cancelled: () => calls.filter((call) => call.startsWith('POST ')) };
}

const cancel = (id: number) => `POST repos/${REPO}/actions/runs/${id}/cancel`;

describe('needed', () => {
  const keep = (fake: Fake) => needed(github(fake).api, REPO, 'visual-shots.yml', new Set([E2E]), MAIN);

  it('keeps the tip at the time of each run of an open PR', () => {
    expect(keep({ pulls: { 7: ['10:30:00'], 8: ['11:30:00'] } })).toEqual(
      new Map([
        [A, '#7'],
        [B, '#8'],
      ]),
    );
  });

  it('keeps every tip an open PR was merged onto', () => {
    expect([...keep({ pulls: { 7: ['10:30:00', '12:30:00'] } }).keys()]).toEqual([A, C]);
  });

  it("keeps the base of GitHub's merge commit, older than the tip at the run's time", () => {
    expect([...keep({ pulls: { 7: ['12:30:00'] }, merged: { 7: A } }).keys()]).toEqual([A, C]);
  });

  it('keeps the tip before too, just after a push', () => {
    expect([...keep({ pulls: { 7: ['11:02:00'] } }).keys()]).toEqual([B]);
    expect([...keep({ pulls: { 7: ['11:01:59'] } }).keys()]).toEqual([B, A]);
  });

  it('takes a push at the very time of a run as its tip', () => {
    expect([...keep({ pulls: { 7: ['10:00:00'] } }).keys()]).toEqual([A]);
  });

  it('keeps nothing for a run of a workflow that takes no screenshots', () => {
    expect(keep({ pulls: { 7: ['10:30:00'] }, from: '.github/workflows/pr.yml' }).size).toBe(0);
  });

  it('keeps nothing for a run older than every listed push', () => {
    expect(keep({ pulls: { 7: ['09:00:00'] } }).size).toBe(0);
  });

  it("keeps a mockup run's commit, not a PR's screenshot run's", () => {
    const dispatched = [
      { id: 1, head_sha: A, display_title: 'Visual shots' },
      { id: 2, head_sha: B, display_title: 'Visual shots · PR #7' },
    ];
    expect(keep({ dispatched })).toEqual(new Map([[A, 'mockup run 1']]));
  });
});

describe('shooters', () => {
  it('is the screenshot workflow and any that starts it', () => {
    expect(shooters(app(), 'visual-shots.yml')).toEqual(new Set(['.github/workflows/visual-shots.yml', E2E]));
  });
});

describe('supersede', () => {
  const run = (env: Record<string, string | undefined>, api: Api, root: string) => {
    const lines: string[] = [];
    supersede(env, api, root, (line) => lines.push(line));
    return lines;
  };
  it('cancels the older runs no open PR compares against', () => {
    const { api, cancelled } = github({ pulls: { 8: ['10:30:00'] } });
    expect(run(ENV, api, app())).toEqual([
      `Cancelled run 20 (bbbbbbb): no open PR compares against it.`,
      `Kept run 10 (aaaaaaa): #8 may compare against it.`,
    ]);
    expect(cancelled()).toEqual([cancel(20)]);
  });

  it('keeps the run whose shots this merge shares, and the one before while that is undecided', () => {
    const { api, cancelled } = github();
    expect(run({ ...ENV, VISUAL_SHOTS_SAME_AS: B }, api, app())).toEqual([
      'Kept run 20 (bbbbbbb): this merge may compare against it.',
      'Kept run 10 (aaaaaaa): this merge may compare against it.',
    ]);
    expect(cancelled()).toEqual([]);
  });

  it("keeps the run whose shots a kept commit's finished run named, and no other", () => {
    const D = 'd'.repeat(40);
    const pushes = [MAIN[0], push(20, B, '11:00:00', 'completed'), push(15, D, '10:30:00'), MAIN[2]];
    const named = github({ pushes, pulls: { 8: ['11:30:00'] }, same: { 20: A } });
    expect(run(ENV, named.api, app())).toEqual([
      'Cancelled run 15 (ddddddd): no open PR compares against it.',
      'Kept run 10 (aaaaaaa): #8 may compare against it.',
    ]);
    const own = github({ pushes, pulls: { 8: ['11:30:00'] } });
    run(ENV, own.api, app());
    expect(own.cancelled()).toEqual([cancel(15), cancel(10)]);
  });

  it('says who needs a run itself, over who shares its shots', () => {
    const pushes = [MAIN[0], push(20, B, '11:00:00', 'completed'), MAIN[2]];
    const { api } = github({ pushes, pulls: { 7: ['11:30:00'], 8: ['10:30:00'] }, same: { 20: A } });
    expect(run(ENV, api, app())).toEqual(['Kept run 10 (aaaaaaa): #8 may compare against it.']);
  });

  it('cancels both when this merge takes its own shots, whichever PR is on it', () => {
    const { api, cancelled } = github({ pulls: { 8: ['12:30:00'] } });
    run(ENV, api, app());
    expect(cancelled()).toEqual([cancel(20), cancel(10)]);
  });

  it('leaves this run, newer runs and finished ones alone', () => {
    const pushes = [push(40, C, '13:00:00'), push(30, C, '12:00:00'), push(10, A, '10:00:00', 'completed')];
    const { api, calls } = github({ pushes });
    expect(run(ENV, api, app())).toEqual(['No older run to cancel.']);
    expect(calls).toEqual([`GET ${PUSHES}`]);
  });

  it("asks for main's runs by its name, encoded", () => {
    const calls: string[] = [];
    const api: Api = (_method, route) => {
      calls.push(route);
      return { workflow_runs: [] };
    };
    run({ ...ENV, GITHUB_REF_NAME: 'release/1' }, api, app());
    expect(calls).toEqual([`${WORKFLOW}event=push&branch=release%2F1&per_page=50`]);
  });

  it.each(['GITHUB_REPOSITORY', 'GITHUB_REF_NAME', 'GITHUB_RUN_ID'])('does nothing without %s', (name) => {
    const { api, calls } = github();
    expect(run({ ...ENV, [name]: undefined }, api, app())).toEqual([]);
    expect(calls).toEqual([]);
  });

  it('does nothing in an app with no visual review', () => {
    const { api, calls } = github();
    expect(run(ENV, api, app(false))).toEqual([]);
    expect(calls).toEqual([]);
  });
});

describe('main', () => {
  const printed = (fake: Fake) => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    main(ENV, app(), github(fake).api);
    return log.mock.calls.map((call): unknown => call[0]);
  };
  const failing = (message: string) => () => {
    throw new Error(message);
  };

  it('prints a line for each older run', () => {
    expect(printed({})).toEqual([
      'Cancelled run 20 (bbbbbbb): no open PR compares against it.',
      'Cancelled run 10 (aaaaaaa): no open PR compares against it.',
    ]);
  });

  it('says which permission is missing, and goes on to the next run', () => {
    expect(printed({ cancel: failing('gh: Resource not accessible (HTTP 403)') })).toEqual([
      "::notice::visual-shots/supersede: run 20 (bbbbbbb) wasn't cancelled: the job needs `actions: write` to cancel older runs",
      "::notice::visual-shots/supersede: run 10 (aaaaaaa) wasn't cancelled: the job needs `actions: write` to cancel older runs",
    ]);
  });

  it('cancels the rest when one has just finished', () => {
    const cancel20 = (route: string) => {
      if (route.includes('/20/')) throw new Error('HTTP 409');
    };
    expect(printed({ cancel: cancel20 })).toEqual([
      "::notice::visual-shots/supersede: run 20 (bbbbbbb) wasn't cancelled: HTTP 409",
      'Cancelled run 10 (aaaaaaa): no open PR compares against it.',
    ]);
  });

  it('never fails the job when the runs can not be listed', () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    main(ENV, app(), failing('HTTP 500'));
    expect(log.mock.calls.map((call): unknown => call[0])).toEqual(['::notice::visual-shots/supersede: HTTP 500']);
  });

  it('says when there is no older run', () => {
    expect(printed({ pushes: [] })).toEqual(['No older run to cancel.']);
  });

  it('runs as a script, and not on import', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    const file = path.join(import.meta.dirname, 'supersede.ts');
    const root = app();
    writeFileSync(path.join(root, '.github/ci.json'), 'not JSON');
    vi.spyOn(process, 'cwd').mockReturnValue(root);
    await importOnly(file);
    expect(log).not.toHaveBeenCalled();
    await runAsScript(file, [], {});
    expect(log.mock.calls.map((call): unknown => call[0])).toEqual([
      expect.stringMatching(/^::notice::visual-shots\/supersede: /),
    ]);
  });
});
