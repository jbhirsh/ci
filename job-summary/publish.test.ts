import { execFileSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { stopTidying } from '../lib/test-copy.ts';
import { importOnly, runAsScript } from '../lib/test-script.ts';
import { BRANCH, TRIES, addRun, indexPage, prune, publish, runsIn, shrinkSite } from './publish.ts';
import type { Run } from './publish.ts';

const NOW = Date.parse('2026-10-29T12:00:00Z');
const made: string[] = [];
const temp = () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'publish-test-'));
  made.push(dir);
  return dir;
};
afterEach(() => {
  for (const dir of made.splice(0)) rmSync(dir, { recursive: true, force: true });
});

/**
 * A folder of downloaded artifacts: each name's report.html.
 *
 * @param artifacts null for one with no report
 */
function downloads(artifacts: Record<string, string | null>) {
  const dir = temp();
  for (const [name, html] of Object.entries(artifacts)) {
    mkdirSync(path.join(dir, name));
    if (html !== null) writeFileSync(path.join(dir, name, 'report.html'), html);
  }
  return dir;
}

/**
 * The run, with the creation time its facts name set to `at`.
 */
function runCreated(run: Run, at: number): Run {
  return (args, cwd, env) =>
    args[0] === 'gh' && args[1] === 'api'
      ? JSON.stringify({
          ...JSON.parse(run(args, cwd, env)),
          created_at: new Date(at).toISOString(),
        })
      : run(args, cwd, env);
}

/**
 * A run's facts.
 */
const meta = (id: number, created: string) => ({
  id,
  number: id,
  workflow: 'CI',
  branch: 'main',
  sha: 'abcdef1234',
  created,
  url: `https://gh/run/${id}`,
});

describe('shrinkSite', () => {
  const html = (site: string, job: string) => readFileSync(path.join(site, `runs/7/${job}/index.html`), 'utf8');
  const old = (tests: string) =>
    `<style>\n  p {}\n</style>\n<script>\n  const data = {"tests":${tests}};\n  document.title = 'x';\n</script>`;

  it('packs plain reports and moves their style and script to files they share', () => {
    const site = temp();
    const dl = downloads({
      'job-summary-a': old('null'),
      'job-summary-b': old('[]'),
      'job-summary-other': '<p>x</p>',
      'job-summary-gone': '<p>y</p>',
    });
    addRun(site, dl, meta(7, '2026-10-29T10:00:00Z'));
    rmSync(path.join(site, 'runs/7/gone/index.html'));
    expect(shrinkSite(site)).toBe(2);
    const [css, js] = readdirSync(path.join(site, 'assets')).sort((a, b) =>
      a.split('.')[1].localeCompare(b.split('.')[1]),
    );
    expect(html(site, 'a')).toContain(`<link rel="stylesheet" href="../../../assets/${css}">`);
    expect(html(site, 'a')).toContain(`<script type="module" src="../../../assets/${js}"></script>`);
    expect(html(site, 'b')).toContain(js);
    for (const name of [css, js]) expect(name).toMatch(/^[0-9a-f]{16}\.(css|js)$/);
    expect(html(site, 'a')).not.toContain('DecompressionStream');
    const code = readFileSync(path.join(site, 'assets', js), 'utf8');
    expect(code).toContain("(document.getElementById('data').textContent)");
    expect(readFileSync(path.join(site, 'assets', css), 'utf8')).toBe('\n  p {}\n');
    expect(html(site, 'other')).toBe('<p>x</p>');
    expect(shrinkSite(site)).toBe(0);
    expect(readdirSync(path.join(site, 'assets'))).toHaveLength(2);
  });

  it('deletes a shared file once no report names it', () => {
    const site = temp();
    addRun(site, downloads({ 'job-summary-a': old('null') }), meta(7, '2026-10-29T10:00:00Z'));
    shrinkSite(site);
    rmSync(path.join(site, 'runs/7'), { recursive: true });
    shrinkSite(site);
    expect(readdirSync(path.join(site, 'assets'))).toEqual([]);
  });
});

describe('addRun and runsIn', () => {
  it("puts each job's report at runs/<run>/<job>/, with the run's facts, merging with what's there", () => {
    const site = temp();
    const dl = downloads({
      'job-summary-check': '<p>check</p>',
      'job-summary-e2e': '<p>e2e</p>',
      'job-summary-none': null,
      other: '<p>x</p>',
    });
    expect(addRun(site, dl, meta(7, '2026-10-29T10:00:00Z'))).toEqual(['check', 'e2e']);
    expect(readFileSync(path.join(site, 'runs/7/check/index.html'), 'utf8')).toBe('<p>check</p>');
    expect(addRun(site, downloads({ 'job-summary-audit': '<p>a</p>' }), meta(7, '2026-10-29T10:00:00Z'))).toEqual([
      'audit',
    ]);
    expect(runsIn(site).map((r) => r.jobs)).toEqual([['audit', 'check', 'e2e']]);
    expect(addRun(site, downloads({}), meta(8, '2026-10-29T11:00:00Z'))).toEqual([]);
  });

  it('lists runs newest first, skipping one with unreadable facts, and none in an empty site', () => {
    const site = temp();
    expect(runsIn(site)).toEqual([]);
    addRun(site, downloads({ 'job-summary-a': 'x' }), meta(1, '2026-10-28T10:00:00Z'));
    addRun(site, downloads({ 'job-summary-a': 'x' }), meta(2, '2026-10-29T10:00:00Z'));
    mkdirSync(path.join(site, 'runs/3'));
    writeFileSync(path.join(site, 'runs/3/meta.json'), 'not json');
    expect(runsIn(site).map((r) => r.id)).toEqual([2, 1]);
  });
});

describe('prune', () => {
  it('deletes runs older than the days kept, or with no facts to date them by', () => {
    const site = temp();
    addRun(site, downloads({ 'job-summary-a': 'x' }), meta(1, '2026-09-01T10:00:00Z'));
    addRun(site, downloads({ 'job-summary-a': 'x' }), meta(2, '2026-10-28T10:00:00Z'));
    mkdirSync(path.join(site, 'runs/3'));
    expect(prune(site, 30, NOW).sort()).toEqual(['1', '3']);
    expect(readdirSync(path.join(site, 'runs'))).toEqual(['2']);
    expect(prune(temp(), 30, NOW)).toEqual([]);
  });
});

describe('prune, at the edge of the days kept', () => {
  it('keeps a run exactly the days old, deleting its folder with what is in it only past that', () => {
    const site = temp();
    const day = 86_400_000;
    const at = (ms: number) => new Date(NOW - ms).toISOString();
    addRun(site, downloads({ 'job-summary-a': 'x' }), meta(1, at(30 * day)));
    addRun(site, downloads({ 'job-summary-a': 'x' }), meta(2, at(30 * day + 1000)));
    expect(prune(site, 30, NOW)).toEqual(['2']);
    expect(readdirSync(path.join(site, 'runs'))).toEqual(['1']);
  });
});

describe('indexPage', () => {
  it("links each run's job reports, newest first, escaping what came from outside", () => {
    const page = indexPage('jbhirsh/sift', [
      { ...meta(2, '2026-10-29T10:00:00Z'), branch: '<b>x</b>', jobs: ['check', 'e2e'] },
    ]);
    expect(page).toContain('<title>Job reports · jbhirsh/sift</title>');
    expect(page).toContain('<a href="runs/2/check/">check</a><a href="runs/2/e2e/">e2e</a>');
    expect(page).toContain('&lt;b&gt;x&lt;/b&gt; · abcdef1 · 2026-10-29 10:00 UTC');
    expect(indexPage('a/b', [])).toContain('No reports yet.');
  });
});

describe('publish', () => {
  /**
   * A bare repo for GitHub, with gh faked and git passed through. `failPushes` throws before git. `fakeGit` skips
   * git (~250 ms a process), so only real-git tests cover failed fetches.
   */
  function setup(
    artifacts: Record<string, string | null>,
    opts: { failPushes?: number; noArtifacts?: boolean; fakeGit?: boolean } = {},
  ) {
    const remote = temp();
    if (!opts.fakeGit) {
      execFileSync('git', ['init', '-q', '--bare', remote]);
      stopTidying(remote);
    }
    let failures = opts.failPushes ?? 0;
    const calls: string[][] = [];
    const envs: Record<string, string>[] = [];
    const run: Run = (args, cwd, extra = {}) => {
      calls.push(args);
      envs.push(extra);
      if (args[0] === 'gh' && args[1] === 'run') {
        if (opts.noArtifacts) throw new Error('no valid artifacts found to download');
        const dir = args[args.indexOf('--dir') + 1];
        for (const [name, html] of Object.entries(artifacts)) {
          mkdirSync(path.join(dir, name), { recursive: true });
          if (html !== null) writeFileSync(path.join(dir, name, 'report.html'), html);
        }
        return '';
      }
      if (args[0] === 'gh') {
        return JSON.stringify({
          run_number: 77,
          name: 'CI',
          head_branch: 'feat',
          head_sha: 'abcdef1234',
          created_at: '2026-10-29T11:00:00Z',
          html_url: 'https://gh/run/77',
        });
      }
      if (args.includes('push') && failures > 0) {
        failures--;
        throw new Error('stale info');
      }
      if (opts.fakeGit) return '';
      return execFileSync(args[0], args.slice(1), {
        cwd,
        encoding: 'utf8',
        env: { ...process.env, ...extra, GIT_TERMINAL_PROMPT: '0' },
      });
    };
    const env = {
      GITHUB_REPOSITORY: 'jbhirsh/sift',
      RUN_ID: '77',
      GH_TOKEN: 'token',
      REMOTE: remote,
    };
    const tree = () =>
      execFileSync('git', ['-C', remote, 'ls-tree', '-r', '--name-only', BRANCH], {
        encoding: 'utf8',
      })
        .split('\n')
        .filter(Boolean);
    const parents = () =>
      execFileSync('git', ['-C', remote, 'rev-list', '--count', BRANCH], {
        encoding: 'utf8',
      }).trim();
    return { env, run, calls, envs, tree, parents };
  }

  it('makes the reports small before it pushes them', () => {
    const s = setup({ 'job-summary-check': '<style>p {}</style><script>\n  const data = {"tests":null};\n</script>' });
    publish(s.env, s.run, NOW);
    expect(s.tree().filter((f) => f.startsWith('assets/'))).toHaveLength(2);
  });

  it("on workflow_run, adds the commit's other finished runs, in one commit", () => {
    const s = setup({ 'job-summary-check': 'x' });
    const listed = {
      workflow_runs: [78, 79].map((id) => ({
        id,
        run_number: id,
        name: 'E2E',
        event: 'pull_request',
        conclusion: 'success',
        head_branch: 'feat',
        head_sha: 'abcdef1234',
        created_at: '2026-10-29T11:00:00Z',
        html_url: `https://gh/run/${id}`,
        head_repository: { full_name: 'jbhirsh/sift' },
      })),
    };
    const run: Run = (args, cwd, env) => {
      if (args[0] === 'gh' && args[1] === 'api' && args[2].includes('head_sha=')) return JSON.stringify(listed);
      // Run 79 uploaded no reports.
      if (args[0] === 'gh' && args[1] === 'run' && args[3] === '79')
        throw new Error('no valid artifacts found to download');
      return s.run(args, cwd, env);
    };
    expect(publish({ ...s.env, GITHUB_EVENT_NAME: 'workflow_run' }, run, NOW)).toBe(
      'Published 1 report for run 77: check.\nPublished 1 report for run 78: check.',
    );
    expect(s.tree()).toContain('runs/77/check/index.html');
    expect(s.tree()).toContain('runs/78/check/index.html');
    expect(s.tree()).not.toContain('runs/79/check/index.html');
    expect(s.parents()).toBe('1');
    const commit = s.calls.find((c) => c.includes('commit-tree'));
    expect(commit?.at(-1)).toBe('Publish job reports for run 77, 78');
  });

  it('on workflow_run, warns of a sibling it could not read', () => {
    const s = setup({ 'job-summary-check': 'x' }, { fakeGit: true });
    const listed = { workflow_runs: [{ id: 78, name: 'E2E', head_repository: { full_name: 'jbhirsh/sift' } }] };
    const run: Run = (args, cwd, env) => {
      if (args[0] === 'gh' && args[1] === 'api' && args[2].includes('head_sha=')) return JSON.stringify(listed);
      if (args[0] === 'gh' && args[1] === 'run' && args[3] === '78') throw new Error('HTTP 502');
      return s.run(args, cwd, env);
    };
    expect(publish({ ...s.env, GITHUB_EVENT_NAME: 'workflow_run' }, run, NOW)).toContain(
      "::warning::job-reports: run 78's reports weren't read: Error: HTTP 502",
    );
  });

  it('on workflow_run, publishes the others when the run that started it has no reports', () => {
    const s = setup({ 'job-summary-check': 'x' }, { fakeGit: true });
    const run: Run = (args, cwd, env) => {
      if (args[0] === 'gh' && args[1] === 'run' && args[3] === '77')
        throw new Error('no valid artifacts found to download');
      if (args[0] === 'gh' && args[1] === 'api' && args[2].includes('head_sha=')) return '{"workflow_runs":[]}';
      return s.run(args, cwd, env);
    };
    expect(publish({ ...s.env, GITHUB_EVENT_NAME: 'workflow_run' }, run, NOW)).toBe('Run 77 has no job reports.');
  });

  it("on workflow_run, still publishes the run's own when the others can't be listed", () => {
    const s = setup({ 'job-summary-check': 'x' }, { fakeGit: true });
    const run: Run = (args, cwd, env) => {
      if (args[0] === 'gh' && args[1] === 'api' && args[2].includes('head_sha=')) throw new Error('HTTP 502');
      return s.run(args, cwd, env);
    };
    expect(publish({ ...s.env, GITHUB_EVENT_NAME: 'workflow_run' }, run, NOW)).toBe(
      "Published 1 report for run 77: check.\n::warning::job-reports: the commit's other runs weren't listed: Error: HTTP 502",
    );
  });

  it('keeps the warnings when the artifacts hold no report', () => {
    const s = setup({ 'job-summary-check': null }, { fakeGit: true });
    const run: Run = (args, cwd, env) => {
      if (args[0] === 'gh' && args[1] === 'api' && args[2].includes('head_sha=')) throw new Error('HTTP 502');
      return s.run(args, cwd, env);
    };
    expect(publish({ ...s.env, GITHUB_EVENT_NAME: 'workflow_run' }, run, NOW)).toBe(
      "Run 77 has no job reports.\n::warning::job-reports: the commit's other runs weren't listed: Error: HTTP 502",
    );
  });

  it('with no reports at all, says why and leaves the branch alone', () => {
    const s = setup({}, { fakeGit: true });
    const commands: string[] = [];
    const run: Run = (args) => {
      commands.push(args[0]);
      if (args[1] === 'run') throw new Error('HTTP 502');
      return args[2].includes('head_sha=') ? '{"workflow_runs":[]}' : '{"head_sha":"abc"}';
    };
    expect(publish({ ...s.env, GITHUB_EVENT_NAME: 'workflow_run' }, run, NOW)).toBe(
      "Run 77 has no job reports.\n::warning::job-reports: run 77's reports weren't read: Error: HTTP 502",
    );
    expect(commands).not.toContain('git');
  });

  it('without workflow_run, asks for no other run of the commit', () => {
    const s = setup({ 'job-summary-check': 'x' }, { fakeGit: true });
    const asked: string[] = [];
    const run: Run = (args, cwd, env) => {
      asked.push(args.join(' '));
      return s.run(args, cwd, env);
    };
    publish(s.env, run, NOW);
    expect(asked.filter((a) => a.includes('head_sha='))).toEqual([]);
  });

  it('starts the branch with the run, its index and no history', () => {
    const s = setup({ 'job-summary-check': '<p>check</p>' });
    expect(publish(s.env, s.run, NOW)).toBe('Published 1 report for run 77: check.');
    expect(s.tree()).toEqual([
      '.nojekyll',
      'index.html',
      'runs/77/check/index.html',
      'runs/77/meta.json',
      'vercel.json',
    ]);
    expect(
      JSON.parse(
        execFileSync('git', ['-C', s.env.REMOTE, 'show', `${BRANCH}:vercel.json`], {
          encoding: 'utf8',
        }),
      ),
    ).toEqual({ git: { deploymentEnabled: false } });
    expect(s.parents()).toBe('1');
    expect(s.calls.some((c) => c.some((arg) => arg.includes('AUTHORIZATION')))).toBe(false);
    expect(s.envs.some((e) => e.GIT_CONFIG_VALUE_0?.startsWith('AUTHORIZATION: basic '))).toBe(true);
  });

  it('tries again when another publish got there first', () => {
    // One refused push is enough to show a retry; more are 6 starts of git each.
    const retried = setup({ 'job-summary-check': 'x' }, { failPushes: 1 });
    expect(publish(retried.env, retried.run, NOW)).toContain('Published 1 report');
    expect(retried.calls.filter((c) => c.includes('push'))).toHaveLength(2);
    expect(retried.tree()).toContain('runs/77/check/index.html');
  });

  it('gives up after its tries when every push is refused, saying why', () => {
    const stuck = setup({ 'job-summary-check': 'x' }, { failPushes: TRIES + 3, fakeGit: true });
    expect(() => publish(stuck.env, stuck.run, NOW)).toThrow('stale info');
    expect(stuck.calls.filter((c) => c.includes('push'))).toHaveLength(TRIES);
  });

  it('publishes nothing for a run with no reports', () => {
    const none = setup({}, { noArtifacts: true });
    expect(publish(none.env, none.run, NOW)).toBe('Run 77 has no job reports.');
    expect(none.calls.some((args) => args[1] === 'api')).toBe(false);
    const empty = setup({ 'job-summary-check': null });
    expect(publish(empty.env, empty.run, NOW)).toBe('Run 77 has no job reports.');
    expect(existsSync(path.join(empty.env.REMOTE, 'refs/heads', BRANCH))).toBe(false);
  });

  it('needs the repository and a run id', () => {
    expect(() => publish({ RUN_ID: 'x', GITHUB_REPOSITORY: 'a/b' })).toThrow('GITHUB_REPOSITORY and RUN_ID are needed');
    for (const RUN_ID of ['12x', 'x12', '1 2', '', undefined]) {
      expect(() => publish({ RUN_ID, GITHUB_REPOSITORY: 'a/b' })).toThrow('GITHUB_REPOSITORY and RUN_ID are needed');
    }
    expect(() => publish({ RUN_ID: '12', GITHUB_REPOSITORY: '' })).toThrow('GITHUB_REPOSITORY and RUN_ID are needed');
  });

  it('gives git its token through the environment, as the header GitHub reads', () => {
    const s = setup({ 'job-summary-check': 'x' });
    publish(s.env, s.run, NOW);
    const header = `AUTHORIZATION: basic ${Buffer.from('x-access-token:token').toString('base64')}`;
    expect(s.envs.filter((e) => e.GIT_CONFIG_VALUE_0 !== undefined)).not.toHaveLength(0);
    for (const e of s.envs.filter((e) => e.GIT_CONFIG_VALUE_0 !== undefined)) {
      expect(e).toEqual({
        GIT_CONFIG_COUNT: '1',
        GIT_CONFIG_KEY_0: 'http.https://github.com/.extraheader',
        GIT_CONFIG_VALUE_0: header,
      });
    }
  });

  /** The branch in the published meta.json. */
  const branchOf = (s: ReturnType<typeof setup>, run: Run) => {
    publish(s.env, run, NOW);
    const meta = execFileSync('git', ['-C', s.env.REMOTE, 'show', `${BRANCH}:runs/77/meta.json`], {
      encoding: 'utf8',
    });
    return JSON.parse(meta).branch;
  };

  it('records the run’s branch', () => {
    const named = setup({ 'job-summary-check': 'x' });
    expect(branchOf(named, named.run)).toBe('feat');
  });

  it('records no branch for a run with none', () => {
    const bare = setup({ 'job-summary-check': 'x' });
    const none: Run = (args, cwd, env) =>
      args[0] === 'gh' && args[1] === 'api'
        ? JSON.stringify({
            run_number: 77,
            name: 'CI',
            head_branch: null,
            head_sha: 'abcdef1234',
            created_at: '2026-10-29T11:00:00Z',
            html_url: 'https://gh/run/77',
          })
        : bare.run(args, cwd, env);
    expect(branchOf(bare, none)).toBe('');
  });

  it('makes the folder the artifacts are downloaded into, and leaves no working folder behind', () => {
    const s = setup({ 'job-summary-check': 'x' });
    let existed = false;
    const spy: Run = (args, cwd, env) => {
      if (args[0] === 'gh' && args[1] === 'run') existed = existsSync(args[args.indexOf('--dir') + 1]);
      return s.run(args, cwd, env);
    };
    publish(s.env, spy, NOW);
    expect(existed).toBe(true);
    const left = () => readdirSync(tmpdir()).filter((f) => f.startsWith('job-reports-'));
    expect(left()).toEqual([]);
    const stuck = setup({ 'job-summary-check': 'x' }, { failPushes: TRIES + 3, fakeGit: true });
    expect(() => publish(stuck.env, stuck.run, NOW)).toThrow('stale info');
    expect(left()).toEqual([]);
    const none = setup({}, { noArtifacts: true });
    publish(none.env, none.run, NOW);
    expect(left()).toEqual([]);
  });

  it('is not undone by its working folder going before it is cleaned up', () => {
    const s = setup({ 'job-summary-check': 'x' });
    const spy: Run = (args, cwd, env) => {
      const out = s.run(args, cwd, env);
      if (args.includes('push') && cwd) rmSync(path.dirname(cwd), { recursive: true });
      return out;
    };
    expect(publish(s.env, spy, NOW)).toContain('Published 1 report');
  });

  it('adds the jobs in name order', () => {
    const s = setup({
      'job-summary-z': 'z',
      'job-summary-m': 'm',
      'job-summary-a': 'a',
      'job-summary-q': 'q',
    });
    expect(publish(s.env, s.run, NOW)).toContain('a, m, q, z');
  });

  describe('beside a run published 10 days before', () => {
    // Published once: each test starts from a copy.
    let published = '';
    beforeAll(() => {
      const old = setup({ 'job-summary-check': 'old' });
      const oldNow = NOW - 10 * 86_400_000;
      publish({ ...old.env, RUN_ID: '70' }, runCreated(old.run, oldNow), oldNow);
      expect(old.tree()).toContain('runs/70/check/index.html');
      // Not one of `made`, which each test's end removes.
      published = mkdtempSync(path.join(tmpdir(), 'published-'));
      cpSync(old.env.REMOTE, published, { recursive: true });
    });
    const beside = (artifacts: Record<string, string>) => {
      const s = setup(artifacts);
      cpSync(published, s.env.REMOTE, { recursive: true });
      return s;
    };

    it('adds a later run, still as one commit', () => {
      const s = beside({ 'job-summary-check': '<p>2</p>', 'job-summary-e2e': '<p>e</p>' });
      expect(publish({ ...s.env, RUN_ID: '78' }, s.run, NOW)).toBe('Published 2 reports for run 77: check, e2e.');
      // The old run is kept by default: KEEP_DAYS is longer than 10 days.
      expect(s.tree()).toContain('runs/70/check/index.html');
      expect(s.tree()).toContain('runs/78/e2e/index.html');
      expect(s.tree()).toContain('vercel.json');
      expect(s.parents()).toBe('1');
    });

    it('prunes by the days kept', () => {
      const s = beside({ 'job-summary-check': 'x' });
      publish({ ...s.env, KEEP_DAYS: '5' }, s.run, NOW);
      expect(s.tree()).not.toContain('runs/70/check/index.html');
      expect(s.tree()).toContain('runs/77/check/index.html');
    });
  });

  it('forgets a lease when the branch it fetched can’t be checked out', () => {
    const s = setup({ 'job-summary-check': 'x' }, { fakeGit: true });
    const run: Run = (args, cwd, env) => {
      if (args[0] === 'git' && args[1] === 'fetch') return '';
      if (args[0] === 'git' && args[1] === 'rev-parse') return 'abc123\n';
      if (args[0] === 'git' && args[1] === 'checkout') throw new Error('cannot check out');
      return s.run(args, cwd, env);
    };
    publish(s.env, run, NOW);
    const push = s.calls.find((c) => c.includes('push')) ?? [];
    expect(push).toContain(`--force-with-lease=refs/heads/${BRANCH}:`);
  });
});

describe('node job-summary/publish.ts, in this process', () => {
  it('runs gh and git as commands, in the site folder, and prints what it published', async () => {
    const bin = temp();
    const gh = path.join(bin, 'gh');
    writeFileSync(
      gh,
      `#!/bin/sh
if [ "$2" = download ]; then
  while [ $# -gt 0 ]; do [ "$1" = --dir ] && d="$2"; shift; done
  mkdir -p "$d/job-summary-check"
  echo '<p>report</p>' > "$d/job-summary-check/report.html"
else
  echo '{"run_number":77,"name":"CI","head_branch":"feat","head_sha":"abcdef1234","created_at":"'$(date -u +%Y-%m-%dT%H:%M:%SZ)'","html_url":"https://gh/run/77"}'
fi
`,
      { mode: 0o755 },
    );
    const remote = temp();
    execFileSync('git', ['init', '-q', '--bare', remote]);
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    const before = readdirSync(process.cwd()).sort();
    try {
      const code = await runAsScript(path.join(import.meta.dirname, 'publish.ts'), [], {
        PATH: `${bin}:${process.env.PATH}`,
        HOME: temp(),
        TMPDIR: tmpdir(),
        GIT_TERMINAL_PROMPT: '0',
        GITHUB_REPOSITORY: 'jbhirsh/sift',
        RUN_ID: '77',
        GH_TOKEN: 'token',
        REMOTE: remote,
      });
      expect(code).toBe(0);
      expect(log).toHaveBeenCalledWith('Published 1 report for run 77: check.');
    } finally {
      log.mockRestore();
    }
    const tree = execFileSync('git', ['-C', remote, 'ls-tree', '-r', '--name-only', BRANCH], {
      encoding: 'utf8',
    });
    expect(tree).toContain('runs/77/check/index.html');
    expect(readdirSync(process.cwd()).sort()).toEqual(before);
  });
});

describe('importing job-summary/publish.ts', () => {
  it('publishes nothing and prints nothing', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    try {
      expect(await importOnly(path.join(import.meta.dirname, 'publish.ts'))).toBeUndefined();
      expect(log).not.toHaveBeenCalled();
    } finally {
      log.mockRestore();
    }
  });

  it('tells Vercel to deploy nothing from the branch', async () => {
    vi.resetModules();
    const { VERCEL_JSON } = await import('./publish.ts');
    expect(JSON.parse(VERCEL_JSON)).toEqual({ git: { deploymentEnabled: false } });
  });
});
