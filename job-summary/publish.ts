// Publishes a run's job reports to the Pages branch `job-reports`, at
// runs/<run>/<job>/, so test jobs need no write access. Their style and script
// go in assets/, shared, which keeps the site small (ci#495). On workflow_run it also
// adds the commit's other finished runs (siblings.ts), whose own publish may
// have been cancelled while waiting.
//
//   node publish.ts   (env: RUN_ID, GITHUB_REPOSITORY, GH_TOKEN, KEEP_DAYS,
//                       GITHUB_EVENT_NAME, REMOTE for tests)

import { execFileSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { KEEP_DAYS } from './limits.ts';
import { ASSETS, repack, split } from './report.ts';
import { isMain } from '../lib/entry.ts';
import { noReports, runsPath, siblingsOf } from './siblings.ts';
import type { SiblingRun } from './siblings.ts';
import { must } from '../lib/must.ts';

export type Run = (args: string[], cwd?: string, env?: Record<string, string>) => string;

// The branch keeps only what Pages serves: KEEP_DAYS of reports and their shared files, an index, vercel.json
// and no history. Each
// publish is one parentless commit with a lease, retried. A concurrency group alone would drop runs.

/** A page's mention of a shared file (report.ts split). */
const SHARED = new RegExp(`"\\.\\./\\.\\./\\.\\./${ASSETS}/([0-9a-f]+\\.(?:css|js))"`, 'g');
/** The branch Pages serves. */
export const BRANCH = 'job-reports';
/**
 * Stops Vercel deploying the branch. Publish previews took about 40% of the free 100 deploys a day. That daily
 * limit ran out on 2026-11-13, holding every PR's Vercel check.
 */
export const VERCEL_JSON = `${JSON.stringify({ git: { deploymentEnabled: false } }, null, 2)}\n`;
/** What each job's report artifact's name starts with; the rest is the job's slug. */
const ARTIFACT_PREFIX = 'job-summary-';
/** How many times a push is tried when another publish got there first. */
export const TRIES = 6;

/** A run's facts, kept beside its reports for the index. */
export type RunMeta = {
  id: number;
  number: number;
  workflow: string;
  branch: string;
  sha: string;
  /** ISO time */
  created: string;
  url: string;
  /** the report folders */
  jobs: string[];
};

/**
 * Text escaped for HTML.
 */
function esc(text: string) {
  return text.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c] ?? c);
}

/**
 * The runs the site holds, newest first, each from its meta.json.
 */
export function runsIn(site: string): RunMeta[] {
  const dir = path.join(site, 'runs');
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .flatMap((id) => {
      try {
        const meta = JSON.parse(readFileSync(path.join(dir, id, 'meta.json'), 'utf8')) as RunMeta;
        return [meta];
      } catch {
        return [];
      }
    })
    .sort((a, b) => Date.parse(b.created) - Date.parse(a.created));
}

/**
 * Puts a run's reports in the site: each artifact folder's report.html at
 * runs/<run>/<job>/index.html, with the run's facts beside them.
 *
 * @param site
 * @param downloaded the folder the artifacts were downloaded into
 * @param meta
 * @returns the jobs added
 */
export function addRun(site: string, downloaded: string, meta: Omit<RunMeta, 'jobs'>): string[] {
  const jobs = readdirSync(downloaded)
    .filter((name) => name.startsWith(ARTIFACT_PREFIX))
    .filter((name) => existsSync(path.join(downloaded, name, 'report.html')))
    .sort();
  if (!jobs.length) return [];
  const runDir = path.join(site, 'runs', String(meta.id));
  const slugs = jobs.map((name) => {
    const slug = name.slice(ARTIFACT_PREFIX.length);
    mkdirSync(path.join(runDir, slug), { recursive: true });
    cpSync(path.join(downloaded, name, 'report.html'), path.join(runDir, slug, 'index.html'));
    return slug;
  });
  const before = existsSync(path.join(runDir, 'meta.json'))
    ? (JSON.parse(readFileSync(path.join(runDir, 'meta.json'), 'utf8')) as RunMeta)
    : null;
  const all = [...new Set([...(before?.jobs ?? []), ...slugs])].sort();
  writeFileSync(path.join(runDir, 'meta.json'), JSON.stringify({ ...meta, jobs: all }, null, 2));
  return slugs;
}

/**
 * Deletes runs older than `days`, or with no facts to date them by.
 *
 * @param site
 * @param days
 * @param now milliseconds
 * @returns the run folders deleted
 */
export function prune(site: string, days: number, now: number): string[] {
  const dir = path.join(site, 'runs');
  if (!existsSync(dir)) return [];
  const kept = new Set(
    runsIn(site)
      .filter((m) => now - Date.parse(m.created) <= days * 86_400_000)
      .map((m) => String(m.id)),
  );
  const gone = readdirSync(dir).filter((id) => !kept.has(id));
  for (const id of gone) rmSync(path.join(dir, id), { recursive: true, force: true });
  return gone;
}

/** Packs one report and takes its shared files out to `assets`, adding what it links to `used`. */
function shrinkReport(file: string, assets: string, used: Set<string>): boolean {
  const before = readFileSync(file, 'utf8');
  const packed = repack(before) ?? before;
  const parts = split(packed);
  const after = parts?.page ?? packed;
  for (const [name, text] of Object.entries(parts?.files ?? {})) {
    mkdirSync(assets, { recursive: true });
    writeFileSync(path.join(assets, name), text);
  }
  for (const [, name] of after.matchAll(SHARED)) used.add(must(name));
  if (after === before) return false;
  writeFileSync(file, after);
  return true;
}

/**
 * Makes the site's reports small (ci#495). It packs plain data, shares each
 * template's style and script, and deletes shared files no report names.
 *
 * @returns how many reports it rewrote
 */
export function shrinkSite(site: string): number {
  const assets = path.join(site, ASSETS);
  const used = new Set<string>();
  let rewritten = 0;
  for (const { id, jobs } of runsIn(site)) {
    for (const job of jobs) {
      const file = path.join(site, 'runs', String(id), job, 'index.html');
      if (existsSync(file) && shrinkReport(file, assets, used)) rewritten++;
    }
  }
  if (existsSync(assets)) for (const name of readdirSync(assets)) if (!used.has(name)) rmSync(path.join(assets, name));
  return rewritten;
}

/**
 * The site's front page: its runs, newest first, each with its jobs'
 * reports.
 *
 * @param repo owner/name
 * @param runs newest first
 */
export function indexPage(repo: string, runs: RunMeta[]) {
  const rows = runs
    .map(
      (r) =>
        `<li><a class="run" href="${esc(r.url)}">${esc(r.workflow)} #${r.number}</a> <span>${esc(r.branch)} · ${esc(r.sha.slice(0, 7))} · ${esc(new Date(r.created).toISOString().slice(0, 16).replace('T', ' '))} UTC</span><div>${r.jobs
          .map((j) => `<a href="runs/${r.id}/${esc(j)}/">${esc(j)}</a>`)
          .join('')}</div></li>`,
    )
    .join('\n');
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Job reports · ${esc(repo)}</title>
<style>
:root { --bg: #f7f8fa; --fg: #1c2230; --muted: #5d6677; --line: #dfe3ea; --accent: #2f5fd0; color-scheme: light dark; }
@media (prefers-color-scheme: dark) { :root { --bg: #12151b; --fg: #e4e8ef; --muted: #98a2b3; --line: #2c323d; --accent: #7ea2ff; } }
body { background: var(--bg); color: var(--fg); font: 14px/1.5 system-ui, sans-serif; margin: 0; padding: 24px max(16px, env(safe-area-inset-left)); }
main { max-width: 860px; margin: 0 auto; } h1 { font-size: 20px; } a { color: var(--accent); }
ul { list-style: none; padding: 0; } li { border-bottom: 1px solid var(--line); padding: 10px 0; }
li span { color: var(--muted); font-size: 13px; } li div { display: flex; flex-wrap: wrap; gap: 4px 14px; margin-top: 4px; font-size: 13px; }
</style></head>
<body><main><h1>Job reports for ${esc(repo)}</h1>
<p>Each CI run's job reports, from jbhirsh/ci's job-summary, for the last ${KEEP_DAYS} days.</p>
<ul>
${rows || '<li>No reports yet.</li>'}
</ul></main></body></html>
`;
}

/**
 * A command, run in a folder, its output returned, throwing when it fails.
 */
function realRun(args: string[], cwd?: string, env?: Record<string, string>): string {
  const [cmd, ...rest] = args;
  return execFileSync(must(cmd), rest, {
    cwd,
    env: { ...process.env, ...env },
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
    timeout: 120_000,
  });
}

/**
 * A run's facts for its meta.json.
 */
function metaOf(id: number, info: SiblingRun): Omit<RunMeta, 'jobs'> {
  return {
    id,
    number: info.run_number,
    workflow: info.name,
    branch: info.head_branch ?? '',
    sha: info.head_sha,
    created: info.created_at,
    url: info.html_url,
  };
}

type Found = {
  run: Run;
  repo: string;
  runId: string;
  alongside: boolean;
  /** Downloads a run's reports: their folder, or null. */
  found: (id: number) => string | null;
  warnings: string[];
};

/** The runs whose reports this publish adds. */
function runBatch({ run, repo, runId, alongside, found, warnings }: Found) {
  const batch: { meta: Omit<RunMeta, 'jobs'>; dir: string }[] = [];
  const own = found(Number(runId));
  if (!own && !alongside) return batch;
  const info = JSON.parse(run(['gh', 'api', `repos/${repo}/actions/runs/${runId}`])) as SiblingRun;
  if (own) batch.push({ meta: metaOf(Number(runId), info), dir: own });
  if (!alongside) return batch;
  let listed: unknown = null;
  try {
    listed = JSON.parse(run(['gh', 'api', runsPath(repo, info.head_sha)]));
  } catch (error) {
    warnings.push(`::warning::job-reports: the commit's other runs weren't listed: ${String(error)}`);
  }
  for (const other of siblingsOf(listed, repo, Number(runId))) {
    const dir = found(other.id);
    if (dir) batch.push({ meta: metaOf(other.id, other), dir });
  }
  return batch;
}

type Git = (args: string[]) => string;

/** Checks out the branch as the remote has it: its commit, or '' when it has none yet. */
function checkOut(git: Git): string {
  try {
    git(['fetch', '-q', '--depth=1', 'origin', BRANCH]);
    const lease = git(['rev-parse', 'FETCH_HEAD']).trim();
    git(['checkout', '-q', '--force', '-B', BRANCH, 'FETCH_HEAD']);
    return lease;
  } catch {
    return '';
  }
}

/** Prunes and packs the site, and writes its front page. */
function writeSite({ site, repo, days, now }: { site: string; repo: string; days: number; now: number }) {
  prune(site, days, now);
  shrinkSite(site);
  writeFileSync(path.join(site, 'index.html'), indexPage(repo, runsIn(site)));
  writeFileSync(path.join(site, '.nojekyll'), '');
  writeFileSync(path.join(site, 'vercel.json'), VERCEL_JSON);
}

type Added = { number: number; jobs: string[] };

/** Commits the site as it stands and pushes it over `lease`, failing if the branch moved. */
function push(git: Git, lease: string, added: Added[]) {
  git(['add', '--all', '.']);
  const tree = git(['write-tree']).trim();
  const numbers = added.map(({ number }) => number).join(', ');
  const commit = git(['commit-tree', tree, '-m', `Publish job reports for run ${numbers}`]).trim();
  git(['push', '-q', `--force-with-lease=refs/heads/${BRANCH}:${lease}`, 'origin', `${commit}:refs/heads/${BRANCH}`]);
}

const publishedLine = ({ number, jobs }: Added) =>
  `Published ${jobs.length} report${jobs.length === 1 ? '' : 's'} for run ${number}: ${jobs.join(', ')}.`;

/**
 * Publishes a run's reports: up to TRIES times reads, adds, prunes, indexes and pushes.
 *
 * @param env
 * @param run
 * @param now milliseconds
 * @returns what happened
 */
export function publish(env: Record<string, string | undefined>, run: Run = realRun, now: number = Date.now()): string {
  const repo = env.GITHUB_REPOSITORY ?? '';
  const runId = env.RUN_ID ?? '';
  const token = env.GH_TOKEN ?? '';
  const days = Number(env.KEEP_DAYS) || KEEP_DAYS;
  if (!repo || !/^\d+$/.test(runId)) throw new Error('GITHUB_REPOSITORY and RUN_ID are needed');
  const work = mkdtempSync(path.join(tmpdir(), 'job-reports-'));
  try {
    const warnings: string[] = [];
    const found = (id: number) => {
      const dir = path.join(work, 'artifacts', String(id));
      mkdirSync(dir, { recursive: true });
      try {
        run(['gh', 'run', 'download', String(id), '--repo', repo, '--pattern', 'job-summary-*', '--dir', dir]);
        return dir;
      } catch (error) {
        // A run whose own publish was cancelled has only this one, so say so.
        const message = String((error as { stderr?: unknown }).stderr || error);
        if (!noReports(message)) warnings.push(`::warning::job-reports: run ${id}'s reports weren't read: ${message}`);
        return null;
      }
    };
    const alongside = env.GITHUB_EVENT_NAME === 'workflow_run';
    const batch = runBatch({ run, repo, runId, alongside, found, warnings });
    if (!batch.length) return [`Run ${runId} has no job reports.`, ...warnings].join('\n');
    const site = path.join(work, 'site');
    mkdirSync(site);
    // The token goes by environment: a command line shows in errors and process lists.
    const auth = {
      GIT_CONFIG_COUNT: '1',
      GIT_CONFIG_KEY_0: 'http.https://github.com/.extraheader',
      GIT_CONFIG_VALUE_0: `AUTHORIZATION: basic ${Buffer.from(`x-access-token:${token}`).toString('base64')}`,
    };
    const git = (args: string[]) => run(['git', ...args], site, auth);
    git(['init', '-q']);
    git(['remote', 'add', 'origin', env.REMOTE || `https://github.com/${repo}.git`]);
    git(['config', 'user.name', 'github-actions[bot]']);
    git(['config', 'user.email', '41898282+github-actions[bot]@users.noreply.github.com']);
    for (let attempt = 1; attempt <= TRIES; attempt++) {
      const lease = checkOut(git);
      const added = batch
        .map(({ meta, dir }) => ({ number: meta.number, jobs: addRun(site, dir, meta) }))
        .filter(({ jobs }) => jobs.length);
      if (!added.length) return [`Run ${runId} has no job reports.`, ...warnings].join('\n');
      writeSite({ site, repo, days, now });
      try {
        push(git, lease, added);
        return [...added.map(publishedLine), ...warnings].join('\n');
      } catch (error) {
        if (attempt === TRIES) throw error;
      }
    }
    return '';
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

if (isMain(import.meta.url)) {
  console.log(publish(process.env));
}
