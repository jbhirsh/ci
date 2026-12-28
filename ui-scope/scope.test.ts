import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { PAGES } from '../lib/github.ts';
import { copyInto, NO_TIDYING } from '../lib/test-copy.ts';
import { importOnly, runAsScript, stepOutputs } from '../lib/test-script.ts';
import { changedPaths, harmless, decide, leavesScreens, main, touchesUi, workflowOf, worthComparing } from './scope.ts';
import type { Api } from '../lib/comment.ts';

const files =
  (...list: { filename: string; previous_filename?: string }[]): Api =>
  (_method, route) => {
    expect(route).toMatch(/^repos\/o\/r\/pulls\/7\/files\?per_page=100&page=1$/);
    return list;
  };

describe('leavesScreens', () => {
  it.each([
    'api/_lib/rulebookSearch.ts',
    'api/_resolvers/index.ts',
    'src/__tests__/claudeCache.test.ts',
    'src/utils/thing.test.tsx',
    'drizzle/0015_x.sql',
    'scripts/index-files.ts',
    'eval/prompts.ts',
    'docs/plan.md',
    'README.md',
    'CLAUDE.md',
    'LICENSE',
    '.claude/settings.json',
    '.github/pull_request_template.md',
    '.github/CODEOWNERS',
    '.github/ISSUE_TEMPLATE/feature.md',
  ])('%s changes no screen', (file) => {
    expect(leavesScreens(file)).toBe(true);
  });

  it.each([
    'src/components/GameCard.tsx',
    'src/index.css',
    'src/gql/graphql.ts',
    'public/icon.svg',
    'index.html',
    'package.json',
    'package-lock.json',
    'vite.config.ts',
    'e2e/visual.ts',
    'e2e/phone.spec.ts',
    'shared/isoRegions.ts',
    'test-fixtures/game-room.fixture.json',
    '.prettierrc',
    '.github/workflows/e2e.yml',
    '.github/workflows/visual-shots.yml',
    '.github/actions/setup/action.yml',
    '.github/ci.json',
    'api/screen.png',
  ])('%s may change a screen', (file) => {
    expect(leavesScreens(file)).toBe(file === 'api/screen.png');
  });
});

describe('touchesUi', () => {
  it('is false only when every file leaves the screens alone', () => {
    expect(touchesUi(['api/_lib/a.ts', 'src/__tests__/a.test.ts'])).toBe(false);
    expect(touchesUi(['api/_lib/a.ts', 'src/App.tsx'])).toBe(true);
  });

  it('is true for no files at all: a diff nobody can read is no proof', () => {
    expect(touchesUi([])).toBe(true);
  });
});

describe('a narrower question', () => {
  const shots = { workflow: '.github/workflows/visual-shots.yml', shots: true };

  it.each([
    'e2e/home.spec.ts',
    'e2e/phone.spec.ts',
    'e2e/deep/visually.spec.ts',
    'e2e/visual.spec.ts-old/a.spec.ts',
    '.github/workflows/e2e.yml',
  ])('%s changes no screenshot', (changed) => {
    expect(leavesScreens(changed, shots)).toBe(true);
  });

  it.each([
    'e2e/visual.spec.ts',
    'e2e/coverage/coverage.spec.ts',
    'e2e/visual.ts',
    'e2e/fixtures.ts',
    'e2e/fixtures/files.ts',
    'tests/visual/pages.spec.ts',
    'src/e2e/a.spec.ts',
    'e2e/a.spec.ts-snapshots/home.png',
    '.github/workflows/visual-shots.yml',
    '.github/actions/setup/action.yml',
    '.github/ci.json',
  ])('%s may change a screenshot', (changed) => {
    expect(leavesScreens(changed, shots)).toBe(false);
  });

  it('counts only the running workflow, and every spec, for its own jobs', () => {
    const own = { workflow: '.github/workflows/e2e.yml' };
    expect(leavesScreens('.github/workflows/e2e.yml', own)).toBe(false);
    expect(leavesScreens('.github/workflows/ci.yml', own)).toBe(true);
    expect(leavesScreens('e2e/home.spec.ts', own)).toBe(false);
    expect(touchesUi(['e2e/home.spec.ts'], shots)).toBe(false);
    expect(worthComparing(['e2e/visual.spec.ts', 'e2e/home.spec.ts'], shots)).toBe(true);
    expect(worthComparing(['e2e/home.spec.ts'], shots)).toBe(false);
  });

  it('reads the running workflow from its ref', () => {
    expect(workflowOf('o/r/.github/workflows/e2e.yml@refs/pull/7/merge')).toBe('.github/workflows/e2e.yml');
    expect(workflowOf('')).toBeUndefined();
    expect(workflowOf(undefined)).toBeUndefined();
  });

  const env = {
    EVENT_NAME: 'pull_request',
    REPO: 'o/r',
    PR: '7',
    GITHUB_WORKFLOW_REF: 'o/r/.github/workflows/e2e.yml@refs/pull/7/merge',
    SCREENSHOTS: 'visual-shots.yml',
  };

  it('looks for comments only in what would run something', () => {
    const asked: string[][] = [];
    decide(env, files({ filename: 'e2e/home.spec.ts' }, { filename: 'api/a.ts' }), (list) => {
      asked.push(list);
      return [];
    });
    expect(asked).toEqual([['e2e/home.spec.ts']]);
  });

  it('gives no `screens` answer unasked', () => {
    const unasked = { ...env, SCREENSHOTS: '' };
    expect('screens' in decide(unasked, files({ filename: 'api/a.ts' }))).toBe(false);
  });

  it('runs the browser tests but takes no screenshot for a change to a test alone', () => {
    expect(decide(env, files({ filename: 'e2e/home.spec.ts' }))).toEqual({
      ui: true,
      screens: false,
      compare: true,
      why: 'e2e/home.spec.ts can change a screen: everything runs; no screenshot can differ',
    });
  });

  it('answers each for its own workflow', () => {
    expect(decide(env, files({ filename: '.github/workflows/visual-shots.yml' }))).toMatchObject({
      ui: false,
      screens: true,
      why: '1 file(s), none that can change a screen: the browser jobs skip, the screenshots run',
    });
    expect(decide(env, files({ filename: '.github/workflows/ci.yml' }))).toMatchObject({
      ui: false,
      screens: false,
    });
  });

  it('takes the screenshots when it cannot tell', () => {
    expect(decide({ ...env, EVENT_NAME: 'push' }, files())).toMatchObject({ ui: true, screens: true });
    expect(decide(env, files())).toMatchObject({ ui: true, screens: true });
  });

  it('writes `screens` only when asked', () => {
    const out = stepOutputs();
    vi.stubEnv('GITHUB_OUTPUT', out.file);
    main(env, files({ filename: 'api/a.ts' }), () => {});
    vi.unstubAllEnvs();
    expect(out.read()).toEqual({ ui: 'false', screens: 'false', compare: 'false' });
  });
});

describe('changedPaths', () => {
  it("lists a rename's old path too, so a file moved out of the UI counts", () => {
    expect(changedPaths(files({ filename: 'api/a.ts', previous_filename: 'src/a.ts' }), 'o/r', 7)).toEqual([
      'api/a.ts',
      'src/a.ts',
    ]);
  });

  it('gives null when the list may be cut short', () => {
    const full: Api = () => Array.from({ length: 100 }, (_, i) => ({ filename: `api/${i}.ts` }));
    expect(changedPaths(full, 'o/r', 7)).toBeNull();
    expect(PAGES).toBeGreaterThan(0);
  });
});

describe('decide', () => {
  const pr = { EVENT_NAME: 'pull_request', REPO: 'o/r', PR: '7' };

  it('skips the UI jobs for an API-only PR (BoardGames#518)', () => {
    const out = decide(
      pr,
      files({ filename: 'api/_lib/rulebookSearch.ts' }, { filename: 'src/__tests__/claudeCache.test.ts' }),
    );
    expect(out.ui).toBe(false);
    expect(out.why).toContain('2 file(s)');
  });

  it("reads the PR's files in a run its job started by hand with its number", () => {
    const dispatched = { ...pr, EVENT_NAME: 'workflow_dispatch' };
    expect(decide(dispatched, files({ filename: 'api/a.ts' })).ui).toBe(false);
    expect(decide({ ...dispatched, PR: '' }, files({ filename: 'api/a.ts' })).ui).toBe(true);
    // 1 is a PR's number too: its files are asked for.
    expect(decide({ ...dispatched, PR: '1' }, files({ filename: 'api/a.ts' })).why).not.toContain('not a pull request');
  });

  it.each([
    [{ EVENT_NAME: 'push', PR: '7' }, 'a push'],
    [{ EVENT_NAME: 'pull_request', PR: '0' }, 'a pull_request'],
    [{ EVENT_NAME: 'pull_request', PR: '1.5' }, 'a pull_request'],
    [{ PR: '7' }, 'a run'],
  ])('runs everything without reading a file for %o', (env, named) => {
    // A file list that would skip the UI jobs, had it been read.
    const out = decide({ REPO: 'o/r', ...env }, files({ filename: 'api/a.ts' }));
    expect(out).toEqual({ ui: true, why: `${named}, not a pull request: everything runs` });
  });

  it('runs everything for a UI file, naming it', () => {
    const out = decide(pr, files({ filename: 'api/a.ts' }, { filename: 'src/Card.tsx' }));
    expect(out).toEqual({
      ui: true,
      why: 'src/Card.tsx can change a screen: everything runs',
      compare: true,
    });
  });

  it.each(['push', 'workflow_dispatch', undefined])('runs everything for a %s', (event) => {
    expect(decide({ ...pr, EVENT_NAME: event }, files()).ui).toBe(true);
  });

  it.each(['', 'x', '0', '1.5', undefined])('runs everything for the PR number %s', (n) => {
    expect(decide({ ...pr, PR: n }, files()).ui).toBe(true);
  });

  it('runs everything when the list is cut short or the call fails', () => {
    const full: Api = () => Array.from({ length: 100 }, (_, i) => ({ filename: `api/${i}.ts` }));
    expect(decide(pr, full)).toEqual({ ui: true, why: 'too many files to list: everything runs' });
    const broken: Api = () => {
      throw new Error('HTTP 502');
    };
    expect(decide(pr, broken)).toEqual({
      ui: true,
      why: 'the file list failed (HTTP 502): everything runs',
    });
  });

  it('names no file when a PR has none', () => {
    expect(decide(pr, files()).why).toBe('no files can change a screen: everything runs');
  });
});

describe('decide, naming what can change a screen', () => {
  it('names three of the files at most, and none that cannot', () => {
    const env = { EVENT_NAME: 'pull_request', REPO: 'o/r', PR: '7' };
    const out = decide(
      env,
      files(
        { filename: 'api/a.ts' },
        { filename: 'src/A.tsx' },
        { filename: 'src/B.tsx' },
        { filename: 'src/C.tsx' },
        { filename: 'src/D.tsx' },
      ),
    );
    expect(out.why).toBe('src/A.tsx, src/B.tsx, src/C.tsx can change a screen: everything runs');
  });
});

describe('a change of comments alone', () => {
  const pr = { EVENT_NAME: 'pull_request', REPO: 'o/r', PR: '7' };
  const both = files({ filename: 'src/a.ts' }, { filename: 'api/b.ts' });

  it('leaves the screens as they were', () => {
    expect(decide(pr, both, (list) => list)).toEqual({
      ui: false,
      why: '2 file(s), none that can change a screen: the screenshot and browser jobs skip',
    });
  });

  it('is only looked for when it could decide', () => {
    expect(worthComparing(['src/a.ts', 'api/b.ts'])).toBe(true);
    expect(worthComparing(['src/a.ts', 'public/x.png'])).toBe(false);
    expect(worthComparing(['api/b.ts'])).toBe(false);
    expect(worthComparing(['.github/ci.json', 'src/a.ts'])).toBe(true);
  });

  /** A checkout whose second commit changes a comment in a.ts, the code of b.ts and a mutation setting. */
  function checkout() {
    const root = mkdtempSync(path.join(tmpdir(), 'ui-scope-'));
    const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('GIT_')));
    const gitIn = (dir: string, ...args: string[]) =>
      execFileSync('git', ['-C', dir, '-c', 'user.name=t', '-c', 'user.email=t@t', ...NO_TIDYING, ...args], {
        env,
        encoding: 'utf8',
      });
    copyInto(root, 'checkout', (dir) => {
      const commit = (a: string, b: string) => {
        writeFileSync(path.join(dir, 'a.ts'), a);
        writeFileSync(path.join(dir, 'b.ts'), b);
        mkdirSync(path.join(dir, '.github'), { recursive: true });
        writeFileSync(path.join(dir, '.github/ci.json'), JSON.stringify({ mutation: b, probe: {} }));
        gitIn(dir, 'add', '-A');
        gitIn(dir, 'commit', '-qm', 'x');
      };
      gitIn(dir, 'init', '-q', '--template=');
      commit('// long\nconst a = 1;\n', 'const b = 1;\n');
      commit('// short\nconst a = 1;\n', 'const b = 2;\n');
    });
    const [head, base] = gitIn(root, 'rev-list', 'HEAD').trim().split('\n');
    return { root, base, head };
  }

  it('is read from a checkout', () => {
    const { root, base, head } = checkout();
    expect(harmless(root, base, head, ['a.ts', 'b.ts', 'c.ts', '.github/ci.json'])).toEqual([
      'a.ts',
      '.github/ci.json',
    ]);
  });

  it('lets main skip the screenshots of a PR of comments alone', () => {
    const { root, base, head } = checkout();
    vi.stubEnv('GITHUB_OUTPUT', path.join(root, 'out'));
    const api: Api = (_method, route) =>
      route.endsWith('/7') ? { base: { sha: base }, head: { sha: head } } : [{ filename: 'a.ts' }];
    const said: string[] = [];
    const step = { EVENT_NAME: 'pull_request', REPO: 'o/r', PR: '7', COMMENTS: '1', HEAD_DIR: root };
    main(step, api, (line) => said.push(line));
    expect(readFileSync(path.join(root, 'out'), 'utf8')).toMatch(/^ui<<(\S+)\nfalse\n/);
    expect(said).toEqual(['ui-scope: 1 file(s), none that can change a screen: the screenshot and browser jobs skip']);
    vi.unstubAllEnvs();
  });
});

describe('the compare output', () => {
  const step = { EVENT_NAME: 'pull_request', REPO: 'o/r', PR: '7' };
  const ran = (env: Record<string, string>) => {
    const out = stepOutputs();
    vi.stubEnv('GITHUB_OUTPUT', out.file);
    const api: Api = (_method, route) =>
      route.endsWith('/7') ? { base: { sha: 'x' }, head: { sha: 'y' } } : [{ filename: 'src/a.ts' }];
    main({ ...step, ...env }, api, () => {});
    vi.unstubAllEnvs();
    return out.read();
  };

  it('asks for a second look when comments alone could decide', () => {
    expect(ran({})).toEqual({ ui: 'true', compare: 'true' });
  });

  it('asks for none on the second look, even when it cannot compare', () => {
    expect(ran({ COMMENTS: '1', HEAD_DIR: '/nowhere' })).toEqual({ ui: 'true', compare: 'false' });
  });

  it('asks for none when no comment could decide', () => {
    const out = stepOutputs();
    vi.stubEnv('GITHUB_OUTPUT', out.file);
    main(
      step,
      () => [{ filename: 'public/x.png' }],
      () => {},
    );
    vi.unstubAllEnvs();
    expect(out.read()).toEqual({ ui: 'true', compare: 'false' });
  });

  it('is not offered for screens that skip, nor beside a change already known to be comments', () => {
    expect(decide(step, files({ filename: 'api/b.ts' }))).not.toHaveProperty('compare');
    expect(
      decide(step, files({ filename: 'src/a.ts' }, { filename: 'src/b.ts' }), () => ['src/a.ts']),
    ).not.toHaveProperty('compare');
  });
});

describe('node ui-scope/scope.ts', () => {
  const file = path.resolve(import.meta.dirname, 'scope.ts');

  it('runs nothing when it is only imported', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    expect(await importOnly(file)).toBeUndefined();
    expect(log).not.toHaveBeenCalled();
    log.mockRestore();
  });

  it('decides for its environment', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    const out = stepOutputs();
    expect(await runAsScript(file, [], { EVENT_NAME: 'push', GITHUB_OUTPUT: out.file })).toBe(0);
    expect(out.read()).toEqual({ ui: 'true', compare: 'false' });
    log.mockRestore();
  });
});
