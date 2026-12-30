import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { main, reuse } from './reuse.ts';
import { MANIFEST } from './shots.ts';
import { importOnly, runAsScript, stepOutputs } from '../lib/test-script.ts';
import type { Api } from '../lib/comment.ts';

const REPO = 'jbhirsh/BoardGames';
const [SHA, TREE, BEFORE, HEAD] = ['a', 'b', 'c', 'd'].map((c) => c.repeat(40));
const SHOT = 'shots/home.png';
const NOW = 1_800_000_000_000;
const DAY = 24 * 60 * 60 * 1000;
const PUSHES = `repos/${REPO}/actions/workflows/visual-shots.yml/runs?event=push&head_sha=`;
const RUNS = `repos/${REPO}/actions/workflows/visual-shots.yml/runs?status=success&per_page=10&`;

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

/** An app's checkout, with its visual-review settings unless told otherwise. */
function app(config = true) {
  const root = mkdtempSync(path.join(tmpdir(), 'reuse-test-'));
  mkdirSync(path.join(root, '.github'));
  const review = {
    workflow: 'visual-shots.yml',
    job: 'visual',
    folders: ['shots'],
    columns: [{ label: 'Phone', file: '{state}.png' }],
    mockupPaths: ['src/**'],
  };
  writeFileSync(path.join(root, '.github/ci.json'), JSON.stringify(config ? { 'visual-review': review } : {}));
  return root;
}

type Listed = { id: number; status?: string; event?: string; head_repository?: { full_name?: string } | null };

type Fake = {
  /** the merged PRs the commit answers */
  pulls?: { head?: { sha?: string } }[];
  /** runs of the merged PR's head */
  pr?: Listed[];
  /** run 4, a PR's earlier one */
  named?: Record<string, unknown>;
  /** push runs of the previous tip */
  push?: Listed[];
  /** push runs of an older tip, D */
  older?: Listed[];
  /** each run's artifacts */
  artifacts?: Record<number, string[]>;
  /** the app's other files */
  files?: Record<string, string>;
  /** `.github/ci.json` before the push and after */
  settings?: [string, string];
  /** each run's manifest, or none to fail its download */
  manifests?: Record<number, Record<string, unknown>>;
  /** the runs whose download holds no shot */
  empty?: number[];
  /** the diff's names, or null when git can't give them */
  changed?: string | null;
};

const manifest = (over: Record<string, unknown> = {}) => ({
  version: 1,
  sha: HEAD,
  base: BEFORE,
  event: 'pull_request',
  mockupIssue: null,
  tree: TREE,
  ...over,
});

/** The fake GitHub and git, answering only the calls that should be made. */
function fakes(fake: Fake) {
  const calls: string[] = [];
  const dirs: string[] = [];
  const listed = (runs: Listed[] = []) => ({
    workflow_runs: runs.map((r) => ({ event: 'workflow_dispatch', head_repository: { full_name: REPO }, ...r })),
  });
  const pulls = fake.pulls ?? [{ head: { sha: HEAD } }];
  const api: Api = (method, route) => {
    calls.push(`${method} ${route}`);
    if (route === `repos/${REPO}/commits/${SHA}/pulls`) return pulls;
    if (route === `${RUNS}head_sha=${HEAD}`) return listed(fake.pr);
    if (route === `${RUNS}head_sha=`) return {};
    const pushed = (runs: Listed[] = []) => listed(runs.map((r) => ({ event: 'push', status: 'completed', ...r })));
    if (route === `${PUSHES}${BEFORE}&per_page=10`) return fake.push ? pushed(fake.push) : {};
    if (route === `${PUSHES}${HEAD}&per_page=10`) return pushed(fake.older);
    if (route === `repos/${REPO}/actions/runs/4`) return fake.named;
    const kept = /\/runs\/(\d+)\/artifacts\?per_page=100&page=1$/.exec(route);
    if (kept) return { artifacts: (fake.artifacts?.[Number(kept[1])] ?? []).map((name) => ({ name })) };
    throw new Error(`no route ${route}`);
  };
  const git = (args: string[]) => {
    const asked = args.join(' ');
    calls.push(asked);
    if (asked === 'rev-parse HEAD') return `${SHA}\n`;
    if (asked === 'rev-parse HEAD^{tree}') return `${TREE}\n`;
    if (asked === `diff --name-only --no-renames ${BEFORE} ${SHA}` && fake.changed !== null) return fake.changed ?? '';
    const shown = [`show ${BEFORE}:.github/ci.json`, `show ${SHA}:.github/ci.json`].indexOf(asked);
    if (shown >= 0 && fake.settings) return fake.settings[shown];
    if (asked === 'ls-files') return `${Object.keys(fake.files ?? {}).join('\n')}\n`;
    throw new Error(`no git ${asked}`);
  };
  const download = (id: number, dir: string) => {
    dirs.push(dir);
    const m = fake.manifests?.[id];
    if (!m) throw new Error('no artifact');
    mkdirSync(path.join(dir, 'shots'), { recursive: true });
    if (!fake.empty?.includes(id)) writeFileSync(path.join(dir, SHOT), 'png');
    writeFileSync(path.join(dir, MANIFEST), JSON.stringify(m));
  };
  return { api, git, download, calls, dirs, now: NOW };
}

function run(fake: Fake, env: Record<string, string> = { GITHUB_REPOSITORY: REPO, BEFORE }, config = true) {
  const root = app(config);
  const f = fakes(fake);
  for (const [file, text] of Object.entries(fake.files ?? {})) {
    mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
    writeFileSync(path.join(root, file), text);
  }
  const log = vi.spyOn(console, 'log').mockImplementation(() => {});
  const found = reuse(env, f, root);
  return { found, taken: existsSync(path.join(root, SHOT)), ...f, log: log.mock.calls.map((c): unknown => c[0]) };
}

describe("reuse, the merged PR's run", () => {
  it('takes its shots of the same files, and leaves nothing behind', () => {
    const got = run({ pr: [{ id: 1 }, { id: 2 }], manifests: { 2: manifest() } });
    expect(got).toMatchObject({ found: { why: 'run 2, which shot these same files', taken: NOW }, taken: true });
    expect(got.log).toEqual(["run 1's shots weren't read: no artifact"]);
    expect(got.dirs.map((d) => existsSync(path.dirname(d)))).toEqual([false, false]);
  });

  it("leaves shots of other files, a mockup's, or none", () => {
    const manifests = {
      1: manifest({ tree: SHA }),
      2: manifest({ mockupIssue: 7 }),
      3: manifest({ tree: undefined }),
      4: manifest(),
    };
    const got = run({ pr: [1, 2, 3, 4].map((id) => ({ id })), manifests, empty: [4], changed: 'src/App.tsx\n' });
    expect(got).toMatchObject({ found: null, taken: false });
    expect(got.dirs).toHaveLength(4);
  });

  it("never takes a push run or a fork's", () => {
    const pr = [
      { id: 1, event: 'push' },
      { id: 2, head_repository: { full_name: 'someone/BoardGames' } },
      { id: 3, head_repository: null },
    ];
    const manifests = { 1: manifest(), 2: manifest(), 3: manifest() };
    const got = run({ pr, manifests, changed: 'src/App.tsx\n' });
    expect(got.found).toBeNull();
    expect(got.dirs).toEqual([]);
  });

  it('copes with a pull request that names no head', () => {
    const got = run({ pulls: [{}, { head: {} }], changed: 'src/App.tsx\n' });
    expect(got.found).toBeNull();
    expect(got.calls).toContain(`GET ${RUNS}head_sha=`);
    // An answer that lists no runs is none, with nothing to download.
    expect(got.dirs).toEqual([]);
  });
});

describe("reuse, the previous tip's run", () => {
  const push = { push: [{ id: 5 }], manifests: { 5: manifest({ sha: BEFORE, event: 'push' }) } };

  it('takes its shots when the push changes no screen', () => {
    expect(run({ ...push, changed: 'api/x.ts\nREADME.md\n' })).toMatchObject({
      found: { why: 'run 5: this push changes no screen', taken: NOW },
      taken: true,
    });
    // No script changed, so nobody reads the app's files.
    expect(run({ ...push, changed: 'README.md' }).calls).not.toContain('ls-files');
  });

  it('takes them when only a browser test or another workflow changed', () => {
    const changed = 'e2e/home.spec.ts\n.github/workflows/e2e.yml\n';
    expect(run({ ...push, changed }).taken).toBe(true);
    expect(run({ ...push, changed: '.github/workflows/visual-shots.yml\n' }).found).toBeNull();
  });

  it("takes them when only other tools' settings changed", () => {
    const changed = '.github/ci.json\nREADME.md\n';
    expect(run({ ...push, changed, settings: ['{"mutation":1}', '{}'] }).taken).toBe(true);
    expect(run({ ...push, changed, settings: ['{"visual-review":1}', '{}'] }).found).toBeNull();
  });

  it('takes the shots itself when the push may change one', () => {
    for (const changed of ['src/App.tsx\n', '', null]) {
      const got = run({ ...push, changed });
      expect(got.found).toBeNull();
      expect(got.dirs).toEqual([]);
    }
  });

  it('takes them after a script changed, unless a screenshot test reaches it', () => {
    const files = {
      'e2e/visual.ts': "import { wait } from '../scripts/waits.ts';",
      'scripts/waits.ts': '',
      'scripts/gif.ts': '',
      'scripts/gif.test.ts': "import './gif.ts';",
      'src/__tests__/gif.test.ts': "import '../../scripts/gif.ts';",
    };
    expect(run({ ...push, files, changed: 'scripts/gif.ts\n' }).taken).toBe(true);
    const got = run({ ...push, files, changed: 'README.md\nscripts/waits.ts\n' });
    expect(got).toMatchObject({ found: null, dirs: [] });
  });

  it('names the tip while its run is still going', () => {
    const got = run({ push: [{ id: 4 }, { id: 5, status: 'queued' }], changed: 'README.md' });
    expect(got.found).toEqual({ why: 'run 5: this push changes no screen', sameAs: BEFORE });
    expect(got.dirs).toEqual([]);
  });

  it('goes back past a tip that took none of its own', () => {
    const artifacts = { 5: ['junit', `visual-shots-same-as-${HEAD}`] };
    const older = [{ id: 3 }];
    const manifests = { 3: manifest({ event: 'push', taken: NOW - DAY }) };
    const got = run({ push: [{ id: 5 }], artifacts, older, manifests, changed: 'README.md' });
    expect(got).toMatchObject({
      found: { why: 'run 3: this push changes no screen', taken: NOW - DAY },
      taken: true,
    });
    const going = run({
      push: [{ id: 5 }],
      artifacts,
      older: [{ id: 3, status: 'in_progress' }],
      changed: 'README.md',
    });
    expect(going.found).toEqual({ why: 'run 3: this push changes no screen', sameAs: HEAD });
  });

  it('takes its own when the tip has no run, or ended with no shots', () => {
    expect(run({ changed: 'README.md' }).found).toBeNull();
    expect(run({ push: [{ id: 5 }], changed: 'README.md' }).found).toBeNull();
  });

  it('takes its own once the shots are over a week old', () => {
    const aged = (taken: number) => ({ 5: manifest({ sha: BEFORE, event: 'push', taken }) });
    const at = (taken: number) => run({ push: [{ id: 5 }], manifests: aged(taken), changed: 'README.md' });
    expect(at(NOW - 7 * DAY).taken).toBe(true);
    expect(at(NOW - 7 * DAY - 1)).toMatchObject({ found: null, taken: false });
  });

  it('leaves a run that shot another commit', () => {
    const manifests = { 5: manifest({ sha: HEAD, event: 'push', tree: SHA }) };
    expect(run({ push: [{ id: 5 }], manifests, changed: 'README.md' }).found).toBeNull();
  });

  it('asks for no diff without a whole commit id', () => {
    for (const before of ['', `x${BEFORE}`, `${BEFORE}c`]) {
      const got = run({ ...push, changed: 'README.md' }, { GITHUB_REPOSITORY: REPO, BEFORE: before });
      expect(got.found).toBeNull();
      expect(got.calls.filter((c) => c.startsWith('diff'))).toEqual([]);
    }
    expect(run({ ...push, changed: 'README.md' }, { GITHUB_REPOSITORY: REPO }).found).toBeNull();
  });
});

describe("reuse, a PR's earlier run", () => {
  const env = { GITHUB_REPOSITORY: REPO, PICTURES_OF: '4', PR: '7' };
  const named = { id: 4, event: 'workflow_dispatch', head_sha: HEAD, display_title: 'Visual shots · PR #7' };

  it('takes its shots, and the main they are built on', () => {
    const got = run({ named, manifests: { 4: manifest({ taken: NOW - DAY }) } }, env);
    const why = 'run 4: nothing pushed since changes a screen';
    expect(got).toMatchObject({ found: { why, taken: NOW - DAY, base: BEFORE }, taken: true });
  });

  it.each([
    ["another PR's run", { ...named, display_title: 'Visual shots · PR #70' }, {}],
    ['shots of another commit', named, { sha: SHA }],
    ['shots over a week old', named, { taken: NOW - 8 * DAY }],
  ])('leaves %s', (_, run4, over) => {
    expect(run({ named: run4, manifests: { 4: manifest(over) } }, env)).toMatchObject({ found: null, taken: false });
  });
});

describe('reuse, with nothing to work from', () => {
  it('asks nothing without a repository or the settings', () => {
    expect(run({}, { BEFORE }).calls).toEqual([]);
    expect(run({}, { GITHUB_REPOSITORY: REPO, BEFORE }, false).calls).toEqual([]);
  });
});

describe('main', () => {
  const env = { GITHUB_REPOSITORY: REPO, BEFORE };

  /** Runs the step over the fakes, gh's download included, and reads what it said. */
  function step(fake: Fake, api?: Api, more = {}) {
    const root = app();
    const f = fakes(fake);
    const downloads: string[][] = [];
    const exec = (cmd: string, args: string[]) => {
      if (cmd === 'git') return f.git(args);
      downloads.push([cmd, ...args.slice(0, -1)]);
      f.download(Number(args[2]), args.at(-1) ?? '');
      return '';
    };
    const out = stepOutputs();
    vi.stubEnv('GITHUB_OUTPUT', out.file);
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    const file = path.join(root, 'env');
    writeFileSync(file, '');
    main({ ...env, GITHUB_ENV: file, ...more }, root, exec, api ?? f.api);
    return {
      env: readFileSync(file, 'utf8'),
      output: out.read(),
      log: log.mock.calls.map((c): unknown => c[0]),
      downloads,
    };
  }

  it("downloads the run's artifact with gh and says it reused it", () => {
    const got = step({ pr: [{ id: 2 }], manifests: { 2: manifest() } });
    expect(got.output).toEqual({ reused: 'true' });
    expect(got.log).toEqual(['Reusing the shots of run 2, which shot these same files.']);
    expect(got.downloads).toEqual([['gh', 'run', 'download', '2', '--repo', REPO, '--name', 'visual-shots', '--dir']]);
  });

  it('tells visual-shots how old the shots are, or whose they are', () => {
    const reused = step({ pr: [{ id: 2 }], manifests: { 2: manifest({ taken: Date.now() - DAY }) } });
    expect(reused.env).toMatch(/^VISUAL_SHOTS_TAKEN=\d{13}\n$/);
    const named = step({ push: [{ id: 5, status: 'queued' }], changed: 'README.md' });
    expect(named.output).toEqual({ reused: 'true' });
    expect(named.env).toBe(`VISUAL_SHOTS_SAME_AS=${BEFORE}\n`);
    const earlier = { id: 4, event: 'workflow_dispatch', head_sha: HEAD, display_title: 'Visual shots · PR #7' };
    const pr = step({ named: earlier, manifests: { 4: manifest({ taken: 5e12 }) } }, undefined, {
      PICTURES_OF: '4',
      PR: '7',
    });
    expect(pr.env).toBe(`VISUAL_SHOTS_TAKEN=5000000000000\nVISUAL_SHOTS_BASE=${BEFORE}\n`);
  });

  it('tells it nothing, and warns of nothing, when there are none to reuse', () => {
    const got = step({ changed: 'src/App.tsx' });
    expect(got).toMatchObject({ env: '', output: { reused: 'false' } });
    expect(got.log).toEqual(['::notice title=Nothing to reuse::The screenshots are taken again.']);
  });

  it('only warns when something fails, so the shots are taken', () => {
    const got = step({}, () => {
      throw new Error('HTTP 502');
    });
    expect(got.output).toEqual({ reused: 'false' });
    expect(got.env).toBe('');
    expect(got.log).toEqual([
      '::warning::visual-shots/reuse: HTTP 502',
      '::notice title=Nothing to reuse::The screenshots are taken again.',
    ]);
  });

  it('does nothing when only imported', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    await importOnly(path.join(import.meta.dirname, 'reuse.ts'));
    expect(log).not.toHaveBeenCalled();
  });

  it('runs as a script in the checkout, with git', async () => {
    const root = app(false);
    const out = stepOutputs();
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    const file = path.join(import.meta.dirname, 'reuse.ts');
    vi.spyOn(process, 'cwd').mockReturnValue(root);
    await runAsScript(file, [], { GITHUB_OUTPUT: out.file, GITHUB_REPOSITORY: REPO });
    expect(out.read()).toEqual({ reused: 'false' });
    expect(log.mock.calls.map((c): unknown => c[0])).toEqual([
      '::notice title=Nothing to reuse::The screenshots are taken again.',
    ]);
  });
});
