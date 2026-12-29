import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import ts from 'typescript';
import { importOnly, runAsScript } from '../lib/test-script.ts';
import { compareIn, earlier, installed, main, samePictures } from './earlier.ts';
import type { Api } from '../lib/comment.ts';
import type { Compare } from './earlier.ts';

const REPO = 'jbhirsh/BoardGames';
const FLOW = '.github/workflows/visual-shots.yml';
const [HEAD, OLD, OLDER] = ['a', 'b', 'c'].map((c) => c.repeat(40));
const RUNS = `repos/${REPO}/actions/workflows/visual-shots.yml/runs?event=workflow_dispatch&branch=claude%2Fx&per_page=50`;

afterEach(() => {
  vi.restoreAllMocks();
});

type Fake = {
  /** the files that differ, with their texts before and after */
  changed?: Record<string, [string, string]>;
  flow?: string;
  /** the merge base of each commit, else `base` */
  left?: Record<string, string>;
  runs?: Record<string, unknown>[];
  /** the runs with pictures, and whether they expired */
  shots?: Record<number, boolean>;
  /** the runs with a failed job */
  failed?: number[];
};

function fake({ changed = {}, flow = '      pictures_of:\n', left = {}, runs = [], shots = {}, failed = [] }: Fake) {
  const asked: string[] = [];
  const api: Api = (_, route) => {
    asked.push(route);
    if (route === RUNS) return { workflow_runs: runs };
    const of = /compare\/release%2F1\.\.\.(\w+)$/.exec(route)?.[1];
    if (of) return { merge_base_commit: { sha: left[of] ?? 'base' } };
    const id = Number(/runs\/(\d+)\/artifacts\?name=visual-shots$/.exec(route)?.[1]);
    const jobs = Number(/runs\/(\d+)\/jobs\?per_page=100$/.exec(route)?.[1]);
    if (jobs) return { jobs: [{ conclusion: null }, { conclusion: failed.includes(jobs) ? 'failure' : 'success' }] };
    if (id) return { artifacts: id in shots ? [{ expired: shots[id] }] : [] };
    throw new Error(`no route ${route}`);
  };
  const git = (args: string[]) => {
    const line = args.join(' ');
    asked.push(line);
    if (line.startsWith('fetch -q --depth=1 --filter=blob:none origin ')) return '';
    if (line.startsWith('diff --name-only --no-renames -z '))
      return Object.keys(changed)
        .map((f) => `${f}\0`)
        .join('');
    if (line === `show ${HEAD}:${FLOW}`) return flow;
    const [, sha, file] = /^show (\w+):(.*)$/.exec(line) ?? [];
    const texts = changed[file ?? ''];
    if (texts) return texts[sha === HEAD ? 1 : 0];
    throw new Error(`no git ${line}`);
  };
  const typescript = vi.fn(() => ts);
  const c: Compare = { api, git, repo: REPO, workflow: 'visual-shots.yml', base: 'release/1', typescript };
  return { c, asked, typescript };
}

const UI = { 'src/App.tsx': ['a();', 'b();'] as [string, string] };

describe('samePictures', () => {
  const same = (f: Fake) => samePictures(OLD, HEAD, fake(f).c);

  it('holds for a push of only tests, the API and documents', () => {
    const f = fake({ changed: { 'e2e/phone.spec.ts': ['', ''], 'api/a.ts': ['', ''], 'README.md': ['', ''] } });
    expect(samePictures(OLD, HEAD, f.c)).toBe(true);
    expect(f.asked).toContain(`fetch -q --depth=1 --filter=blob:none origin ${OLD} ${HEAD}`);
    expect(f.typescript).not.toHaveBeenCalled();
  });

  it('holds for commits of the same files, as after a new message', () => {
    expect(same({})).toBe(true);
  });

  it('holds for only comments, whatever else leaves the screens', () => {
    expect(same({ changed: { 'src/App.tsx': ['a(); // one', 'a(); // two'], 'api/a.ts': ['a', 'b'] } })).toBe(true);
  });

  it('holds for settings no screen depends on', () => {
    expect(same({ changed: { '.github/ci.json': ['{"audit":{"a":1}}', '{"audit":{}}'] } })).toBe(true);
  });

  it.each([
    ['a changed screen', { changed: UI }],
    ['one changed screen among comments', { changed: { 'src/a.ts': ['a(); // 1', 'a(); // 2'], ...UI } }],
    ['a picture', { changed: { 'src/a.png': ['a', 'b'], 'src/b.ts': ['a(); // 1', 'a();'] } }],
    ['a script, which a browser test may import', { changed: { 'scripts/a.ts': ['a()', 'b()'] } }],
    ['the screenshot workflow', { changed: { [FLOW]: ['a: 1', 'a: 2'] } }],
    ['a rebase onto a newer main', { left: { [HEAD]: 'newer' } }],
    ['a branch whose workflow can’t reuse a run', { flow: '      ui:\n' }],
  ] as [string, Fake][])('fails for %s', (_, f) => {
    expect(same(f)).toBe(false);
  });

  it('installs nothing when a file it can’t read for comments differs', () => {
    const f = fake({ changed: { 'src/a.png': ['a', 'b'], ...UI } });
    expect(samePictures(OLD, HEAD, f.c)).toBe(false);
    expect(f.typescript).not.toHaveBeenCalled();
  });
});

const run = (id: number, head_sha: string, status = 'completed', pr = 7) => ({
  id,
  head_sha,
  status,
  event: 'workflow_dispatch',
  display_title: `Visual shots · PR #${pr}`,
});

describe('earlier', () => {
  const find = (f: Fake) => earlier({ pr: 7, head: HEAD, branch: 'claude/x' }, fake(f).c);

  it('keeps the newest run still going', () => {
    expect(find({ runs: [run(1, OLDER), run(3, OLD, 'queued'), run(9, OLD, 'queued', 70)] })).toEqual({
      how: 'keep',
      id: 3,
      sha: OLD,
    });
  });

  it('doesn’t keep a run whose end may already be passed on', () => {
    expect(find({ runs: [run(3, OLD, 'in_progress')], failed: [3] })).toBeNull();
    expect(find({ runs: [run(3, OLD, 'in_progress')], shots: { 3: false } })).toMatchObject({ how: 'from', id: 3 });
  });

  it('takes the newest finished run with pictures', () => {
    const runs = [run(1, OLDER), run(2, OLDER), run(3, OLD)];
    expect(find({ runs, shots: { 1: false, 2: false, 3: true } })).toEqual({ how: 'from', id: 2, sha: OLDER });
  });

  it('replaces a run of the same commit, and may reuse a finished one', () => {
    const runs = [run(3, HEAD, 'in_progress'), run(2, OLD), run(1, HEAD)];
    expect(find({ runs })).toBeNull();
    expect(find({ runs, shots: { 1: false }, changed: UI })).toEqual({ how: 'from', id: 1, sha: HEAD });
  });

  it('finds none when a screen changed since each', () => {
    expect(find({ runs: [run(2, OLD, 'queued'), run(1, OLDER)], shots: { 1: false }, changed: UI })).toBeNull();
  });

  it('looks at the newest five finished runs', () => {
    const runs = [1, 2, 3, 4, 5, 6].map((id) => run(id, OLD));
    expect(find({ runs, shots: { 1: false } })).toBeNull();
    expect(find({ runs, shots: { 2: false } })).toMatchObject({ id: 2 });
  });
});

describe('main', () => {
  const env = { REPO, WORKFLOW: 'visual-shots.yml', BRANCH: 'claude/x', BASE: 'release/1', PR: '7', HEAD };
  const f = fake({ runs: [run(3, OLD, 'queued')] });
  const compare = vi.fn(() => f.c);

  it('prints what to do, how and with which commit', () => {
    expect(main(env, f.c.api, compare)).toBe(`keep 3 ${OLD}`);
    expect(compare).toHaveBeenCalledWith(env, f.c.api, 'release/1');
    expect(main({ ...env, GITHUB_RUN_ATTEMPT: '1' }, f.c.api, compare)).toBe(`keep 3 ${OLD}`);
  });

  it('prints nothing without a run, or in a job run again', () => {
    expect(main(env, f.c.api, () => fake({}).c)).toBe('');
    expect(main({ ...env, GITHUB_RUN_ATTEMPT: '2' }, f.c.api, compare)).toBe('');
  });

  it('prints nothing when something fails, and says why apart from its answer', () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    const down = () => {
      throw new Error('502');
    };
    expect(main(env, down, () => ({ ...f.c, api: down }))).toBe('');
    expect(error).toHaveBeenCalledWith('::notice::visual-shots/earlier: 502');
  });
});

describe('the script', () => {
  it('prints its answer, and nothing on import', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    await importOnly('visual-shots/earlier.ts');
    expect(log).not.toHaveBeenCalled();
    await runAsScript('visual-shots/earlier.ts', [], { GITHUB_RUN_ATTEMPT: '2' });
    expect(log.mock.calls).toEqual([['']]);
  });
});

describe('installed', () => {
  it('installs only what runs, without its scripts, and loads TypeScript', () => {
    const run = vi.fn();
    expect(installed(run)?.createSourceFile).toBeTypeOf('function');
    const root = path.join(import.meta.dirname, '..');
    expect(run).toHaveBeenCalledWith(
      'npm',
      ['ci', '--omit=dev', '--ignore-scripts', '--no-audit', '--no-fund', '--prefix', root],
      { stdio: 'ignore' },
    );
  });
});

describe('compareIn', () => {
  it('reads the job’s names', () => {
    const clone = vi.fn(() => () => '');
    const env = { REPO, WORKFLOW: 'visual-shots.yml', GITHUB_SERVER_URL: 'https://git.example' };
    expect(compareIn(env, fake({}).c.api, 'main', clone)).toMatchObject({
      repo: REPO,
      workflow: 'visual-shots.yml',
      base: 'main',
    });
    expect(clone).toHaveBeenCalledWith(`https://git.example/${REPO}`);
  });
});
