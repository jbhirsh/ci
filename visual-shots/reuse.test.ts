import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { commandIn, main, reuse } from './reuse.ts';
import { MANIFEST } from './shots.ts';
import { importOnly, runAsScript, stepOutputs } from '../lib/test-script.ts';
import type { Api } from '../lib/comment.ts';

const REPO = 'jbhirsh/BoardGames';
const [SHA, TREE, BEFORE, HEAD] = ['a', 'b', 'c', 'd'].map((c) => c.repeat(40));
const SHOT = 'shots/home.png';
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

type Listed = { id: number; event?: string; head_repository?: { full_name?: string } | null };

type Fake = {
  /** the merged PRs the commit answers */
  pulls?: { head?: { sha?: string } }[];
  /** runs of the merged PR's head */
  pr?: Listed[];
  /** push runs of the previous tip */
  push?: Listed[];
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
    if (route === `${RUNS}head_sha=${BEFORE}&event=push`) {
      return listed((fake.push ?? []).map((r) => ({ event: 'push', ...r })));
    }
    throw new Error(`no route ${route}`);
  };
  const git = (args: string[]) => {
    const asked = args.join(' ');
    calls.push(asked);
    if (asked === 'rev-parse HEAD') return `${SHA}\n`;
    if (asked === 'rev-parse HEAD^{tree}') return `${TREE}\n`;
    if (asked === `diff --name-only --no-renames ${BEFORE} ${SHA}` && fake.changed !== null) return fake.changed ?? '';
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
  return { api, git, download, calls, dirs };
}

function run(fake: Fake, env: Record<string, string> = { GITHUB_REPOSITORY: REPO, BEFORE }, config = true) {
  const root = app(config);
  const f = fakes(fake);
  const log = vi.spyOn(console, 'log').mockImplementation(() => {});
  const found = reuse(env, f, root);
  return { found, taken: existsSync(path.join(root, SHOT)), ...f, log: log.mock.calls.map((c) => c[0]) };
}

describe("reuse, the merged PR's run", () => {
  it('takes its shots of the same files, and leaves nothing behind', () => {
    const got = run({ pr: [{ id: 1 }, { id: 2 }], manifests: { 2: manifest() } });
    expect(got).toMatchObject({ found: 'run 2, which shot these same files', taken: true });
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
      found: 'run 5: this push changes no screen',
      taken: true,
    });
  });

  it('takes them when only a browser test or another workflow changed', () => {
    const changed = 'e2e/home.spec.ts\n.github/workflows/e2e.yml\n';
    expect(run({ ...push, changed }).taken).toBe(true);
    expect(run({ ...push, changed: '.github/workflows/visual-shots.yml\n' }).found).toBeNull();
  });

  it('takes the shots itself when the push may change one', () => {
    for (const changed of ['src/App.tsx\n', 'scripts/page-waits.ts\nREADME.md\n', '', null]) {
      const got = run({ ...push, changed });
      expect(got.found).toBeNull();
      expect(got.dirs).toEqual([]);
    }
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

describe('reuse, with nothing to work from', () => {
  it('asks nothing without a repository or the settings', () => {
    expect(run({}, { BEFORE }).calls).toEqual([]);
    expect(run({}, { GITHUB_REPOSITORY: REPO, BEFORE }, false).calls).toEqual([]);
  });
});

describe('main', () => {
  const env = { GITHUB_REPOSITORY: REPO, BEFORE };

  /** Runs the step over the fakes, gh's download included, and reads what it said. */
  function step(fake: Fake, api?: Api) {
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
    main(env, root, exec, api ?? f.api);
    return { output: out.read(), log: log.mock.calls.map((c) => c[0]), downloads };
  }

  it("downloads the run's artifact with gh and says it reused it", () => {
    const got = step({ pr: [{ id: 2 }], manifests: { 2: manifest() } });
    expect(got.output).toEqual({ reused: 'true' });
    expect(got.log).toEqual(['Reusing the shots of run 2, which shot these same files.']);
    expect(got.downloads).toEqual([['gh', 'run', 'download', '2', '--repo', REPO, '--name', 'visual-shots', '--dir']]);
  });

  it('only warns when something fails, so the shots are taken', () => {
    const got = step({}, () => {
      throw new Error('HTTP 502');
    });
    expect(got.output).toEqual({ reused: 'false' });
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
    expect(log.mock.calls.map((c) => c[0])).toEqual([
      '::notice title=Nothing to reuse::The screenshots are taken again.',
    ]);
  });
});

describe('commandIn', () => {
  it('runs in the folder and answers what was printed', () => {
    const root = mkdtempSync(path.join(tmpdir(), 'reuse-cwd-'));
    writeFileSync(path.join(root, 'here'), 'yes');
    const print = "process.stdout.write(require('node:fs').readFileSync('here','utf8'))";
    expect(commandIn(root)(process.execPath, ['-e', print])).toBe('yes');
  });
});
