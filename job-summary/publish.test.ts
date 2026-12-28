import { mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { importOnly } from '../lib/test-script.ts';
import { BRANCH, TRIES, addRun, indexPage, prune, publish, runsIn, shrinkSite } from './publish.ts';
import type { Run } from './publish.ts';
import { NOW, made, meta, temp, setup } from './test-publish.ts';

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

  it('gives up after its tries when every push is refused, saying why', () => {
    const stuck = setup({ 'job-summary-check': 'x' }, { failPushes: TRIES + 3, fakeGit: true });
    expect(() => publish(stuck.env, stuck.run, NOW)).toThrow('stale info');
    expect(stuck.calls.filter((c) => c.includes('push'))).toHaveLength(TRIES);
  });

  it('needs the repository and a run id', () => {
    expect(() => publish({ RUN_ID: 'x', GITHUB_REPOSITORY: 'a/b' })).toThrow('GITHUB_REPOSITORY and RUN_ID are needed');
    for (const RUN_ID of ['12x', 'x12', '1 2', '', undefined]) {
      expect(() => publish({ RUN_ID, GITHUB_REPOSITORY: 'a/b' })).toThrow('GITHUB_REPOSITORY and RUN_ID are needed');
    }
    expect(() => publish({ RUN_ID: '12', GITHUB_REPOSITORY: '' })).toThrow('GITHUB_REPOSITORY and RUN_ID are needed');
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
