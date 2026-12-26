import { afterEach, describe, expect, it, vi } from 'vitest';
import { cancelReplaced, main } from './replaced.ts';
import { importOnly, runAsScript } from '../lib/test-script.ts';
import type { Api } from '../lib/comment.ts';

const REPO = 'jbhirsh/BoardGames';
const ENV = { REPO, WORKFLOW: 'visual-shots.yml', BRANCH: 'claude/a&b', PR: '7' };
const LIST = `repos/${REPO}/actions/workflows/visual-shots.yml/runs?event=workflow_dispatch&branch=claude%2Fa%26b&per_page=50`;
const force = (id: number) => `POST repos/${REPO}/actions/runs/${id}/force-cancel`;

afterEach(() => {
  vi.restoreAllMocks();
});

const run = (id: number, status: string, pr = 7) => ({
  id,
  event: 'workflow_dispatch',
  status,
  display_title: `Visual shots · PR #${pr}`,
});

function fake(runs: ReturnType<typeof run>[], refused: number[] = []) {
  const calls: string[] = [];
  const api: Api = (method, route) => {
    calls.push(`${method} ${route}`);
    if (method === 'GET') return { workflow_runs: runs };
    if (refused.some((id) => route.includes(`/runs/${id}/`))) throw new Error('refused');
    return null;
  };
  return { api, calls };
}

describe('cancelReplaced', () => {
  it("force-cancels the PR's unfinished runs, and no other", () => {
    const mockup = { id: 5, event: 'workflow_dispatch', status: 'queued', display_title: 'Fix a thing' };
    const f = fake([run(1, 'queued'), run(2, 'in_progress'), run(3, 'completed'), run(4, 'pending', 70), mockup]);
    const said: string[] = [];
    cancelReplaced(ENV, f.api, (line) => said.push(line));
    expect(f.calls).toEqual([`GET ${LIST}`, force(1), force(2)]);
    expect(said).toEqual([
      'Cancelled run 1, which the new one replaces.',
      'Cancelled run 2, which the new one replaces.',
    ]);
  });

  it('goes on past a run it cannot cancel, and says why', () => {
    const f = fake([run(1, 'queued'), run(2, 'queued')], [1]);
    const said: string[] = [];
    cancelReplaced(ENV, f.api, (line) => said.push(line));
    expect(f.calls).toEqual([`GET ${LIST}`, force(1), force(2)]);
    expect(said).toEqual([
      "::notice::visual-shots/replaced: run 1 wasn't cancelled: refused",
      'Cancelled run 2, which the new one replaces.',
    ]);
  });

  it('lists every branch when none is named', () => {
    const f = fake([]);
    cancelReplaced({ ...ENV, BRANCH: undefined }, f.api, () => {});
    expect(f.calls[0]).toContain('&branch=&');
  });
});

describe('main', () => {
  it('prints what was cancelled, and never fails', () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    main(ENV, fake([run(1, 'queued')]).api);
    main(ENV, () => {
      throw new Error('no runs today');
    });
    expect(log.mock.calls).toEqual([
      ['Cancelled run 1, which the new one replaces.'],
      ['::notice::visual-shots/replaced: no runs today'],
    ]);
  });

  it('runs as a script, and not on import', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    await importOnly('visual-shots/replaced.ts');
    expect(log).not.toHaveBeenCalled();
    await runAsScript('visual-shots/replaced.ts', [], { ...ENV, PATH: '' });
    expect(log).toHaveBeenCalledWith(expect.stringContaining('::notice::visual-shots/replaced:'));
  });
});
