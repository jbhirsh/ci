import { execFileSync } from 'node:child_process';
import { cpSync, mkdtempSync, readdirSync, rmSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { runAsScript } from '../lib/test-script.ts';
import { BRANCH, TRIES, publish } from './publish.ts';
import type { Run } from './publish.ts';
import { NOW, made, setup, temp } from './test-publish.ts';
import type { Json } from '../lib/test-json.ts';

afterEach(() => {
  for (const dir of made.splice(0)) rmSync(dir, { recursive: true, force: true });
});

/**
 * The run, with the creation time its facts name set to `at`.
 */
function runCreated(run: Run, at: number): Run {
  return (args, cwd, env) =>
    args[0] === 'gh' && args[1] === 'api'
      ? JSON.stringify({
          ...(JSON.parse(run(args, cwd, env)) as Json),
          created_at: new Date(at).toISOString(),
        })
      : run(args, cwd, env);
}

describe('publish', () => {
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
      ) as Json,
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

  it('publishes nothing for a run with no reports', () => {
    const none = setup({}, { noArtifacts: true });
    expect(publish(none.env, none.run, NOW)).toBe('Run 77 has no job reports.');
    expect(none.calls.some((args) => args[1] === 'api')).toBe(false);
    const empty = setup({ 'job-summary-check': null });
    expect(publish(empty.env, empty.run, NOW)).toBe('Run 77 has no job reports.');
    expect(existsSync(path.join(empty.env.REMOTE, 'refs/heads', BRANCH))).toBe(false);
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
    return (JSON.parse(meta) as Json).branch;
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
