import { describe, expect, it } from 'vitest';
import { retake } from './retake.ts';
import type { Api } from '../lib/comment.ts';

const [FAILED, MIDDLE, TIP] = ['a', 'b', 'c'].map((c) => c.repeat(40));
const RUNS = 'repos/o/r/actions/workflows/visual.yml';
const DISPATCH = `POST ${RUNS}/dispatches`;

const failed = {
  id: 1,
  event: 'push',
  head_sha: FAILED,
  head_branch: 'main',
  path: '.github/workflows/visual.yml',
  conclusion: 'failure',
};

type Fake = {
  run?: Partial<typeof failed>;
  tip?: string;
  /** the commit each run named; 3 is the tip's, 2 the one's before it */
  same?: Record<number, string>;
  shots?: number;
  dispatch?: () => unknown;
};

function go({ run, tip = TIP, same = { 3: MIDDLE, 2: FAILED }, shots = 0, dispatch = () => '' }: Fake) {
  const calls: string[] = [];
  const lines: string[] = [];
  const api: Api = (method, route, body) => {
    const call = `${method} ${route}`;
    calls.push(call);
    if (call === 'GET repos/o/r/actions/runs/1/artifacts?name=visual-shots')
      return { artifacts: Array(shots).fill({}) };
    if (call === 'GET repos/o/r/commits/main') return { sha: tip };
    for (const [id, sha] of [
      [3, TIP],
      [2, MIDDLE],
    ] as const) {
      if (call === `GET ${RUNS}/runs?event=push&head_sha=${sha}&per_page=10`) return { workflow_runs: [{ id }] };
      if (call === `GET repos/o/r/actions/runs/${id}/artifacts?per_page=100&page=1`) {
        return { artifacts: same[id] ? [{ name: `visual-shots-same-as-${same[id]}` }] : [] };
      }
    }
    if (call === `GET ${RUNS}/runs?event=push&head_sha=${'d'.repeat(40)}&per_page=10`) return { workflow_runs: [] };
    if (call === DISPATCH) {
      expect(body).toEqual({ ref: 'main' });
      return dispatch();
    }
    throw new Error(`no route ${call}`);
  };
  const log = (line: string) => lines.push(line);
  retake({ run: { ...failed, ...run }, repo: 'o/r', main: 'main', workflow: 'visual.yml', api, log });
  return { calls, lines, started: calls.includes(DISPATCH) };
}

describe('retake', () => {
  it("takes them again when main's tip shares a failed run's pictures, through any merge between", () => {
    const got = go({});
    expect(got.started).toBe(true);
    expect(got.lines).toEqual(["run 1 failed, and main's tip shares its screenshots: taking them again"]);
  });

  it('takes them again after a run that ran out of time', () => {
    expect(go({ run: { conclusion: 'timed_out' } }).started).toBe(true);
  });

  it('asks nothing about any other run', () => {
    for (const run of [
      { conclusion: 'success' },
      { conclusion: 'cancelled' },
      { event: 'workflow_dispatch' },
      { head_branch: 'x' },
      { path: '.github/workflows/not-visual.yml' },
    ]) {
      expect(go({ run }).calls).toEqual([]);
    }
  });

  it('starts nothing when the shots are there, or the tip is the failed commit or has its own', () => {
    const cases: Fake[] = [
      { shots: 1 },
      { tip: FAILED },
      { same: {} },
      { same: { 3: MIDDLE } },
      { tip: 'd'.repeat(40) },
    ];
    for (const fake of cases) expect(go(fake)).toMatchObject({ started: false, lines: [] });
    expect(go({ shots: 1 }).calls).toHaveLength(1);
    expect(go({ tip: FAILED }).calls).toHaveLength(2);
  });

  it('only notes a failure, naming the permission it lacks', () => {
    const failing = (message: string) => () => {
      throw new Error(message);
    };
    const note = "::notice::visual-review/retake: main's screenshots weren't taken again: ";
    expect(go({ dispatch: failing('gh: not accessible (HTTP 403)') }).lines).toEqual([
      `${note}the job needs \`actions: write\``,
    ]);
    expect(go({ dispatch: failing('HTTP 502') }).lines).toEqual([`${note}HTTP 502`]);
  });

  it('does nothing for an event that carries no run', () => {
    const api: Api = () => {
      throw new Error('asked');
    };
    const quiet = { repo: 'o/r', main: 'main', workflow: 'visual.yml', api, log: () => {} };
    expect(() => retake({ ...quiet, run: undefined })).not.toThrow();
  });
});
