// PR before/after GIFs for `ci-videos` apps (sift), via cli.ts. Needs gh, git,
// unzip, ffmpeg.
//
//     node ../ci/gif/cli.ts <pr> [--side-by-side] [--no-before] [--width <px>] [--fps <n>] [--repo owner/name]
//     [--out <dir>]
//                            [--after-run <id>] [--head <sha>] [--only <names>]
//
// "After" is the PR head's run; "before" is a hand run on main with the PR's
// scenarios. Results go to the pictures branch, or `--out`.

import { spawn, spawnSync } from 'node:child_process';
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { gitIn, gifNames, markdownTable, publishFiles, rawUrl, repoFromRemote, sizeNote } from './publish.ts';
import {
  activeWindow,
  cutFilter,
  finalDelayCs,
  gifFilter,
  keptStretches,
  keptTimes,
  lastChangeIn,
  parseColor,
  ringPixels,
  touchSpans,
  videoSideBySideFilter,
} from './video.ts';
import type { GifSettings, VideoSettings } from './settings.ts';
import type { Published } from './publish.ts';
import type { GifOptions, Window } from './video.ts';
import { must } from '../lib/must.ts';

/** How often and how long it waits on a run; tests shorten them. */
export const timing = {
  pollMs: 30_000,
  waitLimitMs: 3 * 60 * 60 * 1000,
  startLimitMs: 5 * 60 * 1000,
};

/** A bold font for the side-by-side labels, where one is found. */
const FONT =
  ['/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf', '/System/Library/Fonts/Supplemental/Arial Bold.ttf'].find(
    (file) => existsSync(file),
  ) ?? null;

const log = (line: string) => process.stderr.write(`${line}\n`);

/** What videos.ts was asked to do. */
export type VideoOptions = {
  pr: number;
  repo: string | undefined;
  sideBySide: boolean;
  width: number;
  fps: number;
  /** skip the "before" run: a new screen has nothing on main to compare */
  noBefore: boolean;
  /** leave the GIFs in this folder, one subfolder a scenario, rather than publish them */
  out?: string;
  /** the run whose videos are "after", rather than the head's newest */
  afterRun?: number;
  /** the commit whose scenarios are played, rather than the PR's head */
  head?: string;
  /** just these scenarios, rather than every one the run recorded */
  only?: string[];
};

const wholeNumber = (flag: string, value: string | undefined) => {
  const n = Number(value);
  if (!value || !Number.isInteger(n) || n <= 0) throw new Error(`${flag} needs a whole number above 0`);
  return n;
};

/** Each flag that takes a value, and what it does with it. */
const VALUES: Record<string, (options: VideoOptions, value: string | undefined) => void> = {
  '--width': (o, v) => (o.width = wholeNumber('--width', v)),
  '--fps': (o, v) => (o.fps = wholeNumber('--fps', v)),
  '--after-run': (o, v) => (o.afterRun = wholeNumber('--after-run', v)),
  '--out': (o, v) => {
    if (!v || v.startsWith('-')) throw new Error('--out needs a folder');
    o.out = v;
  },
  '--head': (o, v) => {
    if (!v || !/^[0-9a-f]{40}$/.test(v)) throw new Error('--head needs a full commit SHA');
    o.head = v;
  },
  '--only': (o, v) => {
    const names = (v ?? '').split(',').filter(Boolean);
    if (names.length === 0 || names.some((n) => !/^\w[\w.-]*$/.test(n))) {
      throw new Error('--only needs scenario names, comma-separated');
    }
    o.only = names;
  },
  '--repo': (o, v) => {
    if (!v || !/^[\w.-]+\/[\w.-]+$/.test(v)) throw new Error('--repo needs owner/name');
    o.repo = v;
  },
};

/** Reads one argument that isn't a switch or the PR number: a flag, with its value. */
function takeValue(options: VideoOptions, flag: string, value: string | undefined) {
  if (!Object.hasOwn(VALUES, flag)) throw new Error(`Unknown argument: ${flag}`);
  VALUES[flag]?.(options, value);
}

/**
 * Reads the command line, with the width and frame rate from the settings
 * unless given.
 */
export function parseVideoArgs(argv: readonly string[], defaults: { width: number; fps: number }): VideoOptions {
  const options: VideoOptions = {
    pr: NaN,
    repo: undefined,
    sideBySide: false,
    width: defaults.width,
    fps: defaults.fps,
    noBefore: false,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = must(argv[i]);
    if (arg === '--side-by-side') options.sideBySide = true;
    else if (arg === '--no-before') options.noBefore = true;
    else if (/^\d+$/.test(arg) && Number.isNaN(options.pr)) options.pr = Number(arg);
    else takeValue(options, arg, argv[++i]);
  }
  if (Number.isNaN(options.pr)) throw new Error('Give the PR number');
  if (options.sideBySide && options.noBefore) throw new Error('--side-by-side needs a before');
  return options;
}

/**
 * Runs a command in the app's checkout; a failure throws unless `allowFail`.
 */
export function run(
  cmd: string,
  args: readonly string[],
  { allowFail = false, cwd }: { allowFail?: boolean; cwd?: string } = {},
) {
  const result = spawnSync(cmd, args, { cwd, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  // A command that couldn't start printed nothing, whatever the types say.
  const printed = result as { stdout: string | null; stderr: string | null };
  const out = { status: result.status, stdout: printed.stdout ?? '', stderr: printed.stderr ?? '' };
  if (out.status !== 0 && !allowFail) {
    throw new Error(`${cmd} ${args.slice(0, 4).join(' ')} failed: ${(out.stderr || out.stdout).slice(0, 500)}`);
  }
  return out;
}

/**
 * gh api's answer, parsed, as the shape the caller reads.
 */
const ghJson = <T>(args: readonly string[]): T => JSON.parse(run('gh', ['api', ...args]).stdout) as T;

/** A workflow run, as much of it as this reads. */
export type Run = {
  id: number;
  status?: string;
  conclusion?: string | null;
};

/**
 * Waits for a run; cancelled errors, red is used. With `justStarted`, a 404 before the first read means retry
 * within the start limit: GitHub can lag (sift#235).
 */
export async function waitForRun(
  repo: string,
  runId: number,
  { justStarted = false }: { justStarted?: boolean } = {},
): Promise<Run> {
  const startedAt = Date.now();
  let seen = false;
  for (;;) {
    const reply = run('gh', ['api', `repos/${repo}/actions/runs/${runId}`], { allowFail: true });
    if (reply.status !== 0) {
      const lagging = justStarted && !seen && Date.now() - startedAt <= timing.startLimitMs;
      retryMissing(reply, lagging, `gh api repos/${repo}/actions/runs/${runId}`);
      log(`  run ${runId}: not readable yet…`);
    } else {
      seen = true;
      const r = JSON.parse(reply.stdout) as Run;
      if (r.status === 'completed') return finished(r, runId);
      if (Date.now() - startedAt > timing.waitLimitMs) {
        throw new Error(`Run ${runId} still ${r.status} after ${timing.waitLimitMs / 3_600_000} h`);
      }
      log(`  run ${runId}: ${r.status}…`);
    }
    await sleep(timing.pollMs);
  }
}

/** Throws for a failed read, unless it is a run too new to be there yet. */
function retryMissing(reply: { stdout: string; stderr: string }, lagging: boolean, what: string) {
  if (lagging && /\b404\b|Not Found/.test(reply.stderr)) return;
  throw new Error(`${what} failed: ${(reply.stderr || reply.stdout).slice(0, 500)}`);
}

/** A completed run, unless it was cancelled. */
function finished(r: Run, runId: number): Run {
  if (r.conclusion === 'cancelled') throw new Error(`Run ${runId} was cancelled before it finished: run this again`);
  if (r.conclusion !== 'success') log(`  run ${runId} ended ${r.conclusion}; using its videos anyway`);
  return r;
}

/**
 * The run's artifact of that name, if it has one.
 */
function artifactOf(repo: string, runId: number, name: string) {
  const { artifacts }: { artifacts: { id: number; name: string }[] } = ghJson([
    `repos/${repo}/actions/runs/${runId}/artifacts`,
  ]);
  return artifacts.find((a) => a.name === name);
}

/**
 * Downloads a run's videos into `into`: { scenario: file }. A scenario that
 * stopped before its last step (set aside in failed/) is warned of and left
 * out.
 */
export function downloadVideos(
  repo: string,
  runId: number,
  artifactName: string,
  into: string,
): Record<string, string> {
  const artifact = artifactOf(repo, runId, artifactName);
  if (!artifact) throw new Error(`Run ${runId} has no ${artifactName} artifact`);
  const zip = path.join(into, 'videos.zip');
  // Binary: straight to a file, not through a string.
  const r = spawnSync('gh', ['api', `repos/${repo}/actions/artifacts/${artifact.id}/zip`], {
    maxBuffer: 1024 ** 3,
  });
  if (r.status !== 0) throw new Error(`Downloading the videos of run ${runId} failed`);
  writeFileSync(zip, r.stdout);
  run('unzip', ['-q', '-o', zip, '-d', into]);
  const failed = path.join(into, 'failed');
  for (const f of existsSync(failed) ? readdirSync(failed) : []) {
    log(`  warning: run ${runId}'s ${path.basename(f, '.mp4')} stopped before its last step; no GIF of it`);
  }
  return Object.fromEntries(
    readdirSync(into)
      .filter((f) => f.endsWith('.mp4'))
      .map((f) => [path.basename(f, '.mp4'), path.join(into, f)]),
  );
}

/**
 * The PR head's run: the newest pull_request run of the workflow on that
 * commit, once one has started.
 */
export async function afterRun(repo: string, workflow: string, sha: string): Promise<Run> {
  for (const startedAt = Date.now(); ;) {
    const { workflow_runs: runs }: { workflow_runs: Run[] } = ghJson([
      `repos/${repo}/actions/workflows/${workflow}/runs?head_sha=${sha}&event=pull_request&per_page=5`,
    ]);
    if (runs.length > 0) return must(runs[0]);
    if (Date.now() - startedAt > timing.waitLimitMs) throw new Error(`No ${workflow} run for ${sha}`);
    log(`  waiting for ${workflow} to start on ${sha.slice(0, 7)}…`);
    await sleep(timing.pollMs);
  }
}

const dispatchRuns = (repo: string, workflow: string): Run[] =>
  ghJson<{ workflow_runs: Run[] }>([
    `repos/${repo}/actions/workflows/${workflow}/runs?event=workflow_dispatch&branch=main&per_page=30`,
  ]).workflow_runs;

/**
 * Runs the workflow by hand on main for the PR's scenarios. If GitHub won't
 * name the run, takes the oldest later hand run that finished with the
 * artifact. So sift's mockup runs (ci#60) are never "before". Reads up to 30.
 */
export async function beforeRun(repo: string, videos: VideoSettings, sha: string): Promise<Run> {
  // Earlier hand runs, so a later one is ours, not another dispatch's. No trust
  // in the local clock.
  const newestBefore = Math.max(0, ...dispatchRuns(repo, videos.workflow).map((r) => r.id));
  // Inputs go as strings (-f): the dispatch API turns away a JSON boolean.
  const dispatch = ['-X', 'POST', `repos/${repo}/actions/workflows/${videos.workflow}/dispatches`, '-f', 'ref=main'];
  for (const [name, value] of Object.entries(videos.inputs)) dispatch.push('-f', `inputs[${name}]=${value}`);
  dispatch.push('-f', `inputs[${videos.scenariosInput}]=${sha}`);
  // GitHub names the run when asked. On 422 (nothing dispatched), ask without
  // that.
  let reply = run('gh', ['api', ...dispatch, '-F', 'return_run_details=true'], { allowFail: true });
  if (reply.status !== 0 && /422|return_run_details/.test(reply.stderr)) reply = run('gh', ['api', ...dispatch]);
  else if (reply.status !== 0) throw new Error(`Starting the run on main failed: ${reply.stderr.slice(0, 500)}`);
  const answer = (reply.stdout.trim() ? JSON.parse(reply.stdout) : {}) as { workflow_run_id?: unknown };
  const named = answer.workflow_run_id;
  if (typeof named === 'number') return { id: named };
  return nextFinished(repo, videos, newestBefore);
}

/** Waits for a hand run newer than `newestBefore` that finished with the artifact. */
async function nextFinished(repo: string, videos: VideoSettings, newestBefore: number): Promise<Run> {
  const passedOver: Set<number> = new Set();
  let seen = false;
  for (const startedAt = Date.now(); ;) {
    const fresh = dispatchRuns(repo, videos.workflow)
      .filter((r) => r.id > newestBefore && !passedOver.has(r.id))
      .sort((a, b) => a.id - b.id);
    seen ||= fresh.length > 0;
    const { found, unfinished } = lookAt(repo, fresh, videos.artifact, passedOver);
    if (found) return found;
    const waited = Date.now() - startedAt;
    if (!seen && waited > timing.startLimitMs) throw new Error('The run on main never started');
    if (waited > timing.waitLimitMs) {
      throw new Error(
        `No run by hand on main since this started finished with ${videos.artifact} within ${timing.waitLimitMs / 3_600_000} h`,
      );
    }
    if (unfinished > 0) log(`  waiting on ${unfinished} run(s) by hand on main…`);
    await sleep(seen ? timing.pollMs : Math.min(5000, timing.pollMs));
  }
}

/** The first of these runs with the artifact, noting the finished ones without it, and how many still run. */
function lookAt(repo: string, runs: Run[], artifact: string, passedOver: Set<number>) {
  let unfinished = 0;
  for (const listed of runs) {
    const r: Run = listed.status ? listed : ghJson([`repos/${repo}/actions/runs/${listed.id}`]);
    if (r.status !== 'completed') {
      unfinished += 1;
      continue;
    }
    if (artifactOf(repo, r.id, artifact)) return { found: r, unfinished };
    log(`  run ${r.id} on main has no ${artifact}: not the one started here`);
    passedOver.add(r.id);
  }
  return { found: null, unfinished };
}

/**
 * A video's width and height.
 */
function size(video: string): [number, number] {
  const [w, h] = run('ffprobe', [
    '-v',
    'error',
    '-select_streams',
    'v:0',
    '-show_entries',
    'stream=width,height',
    '-of',
    'csv=p=0',
    video,
  ])
    .stdout.trim()
    .split(',')
    .map(Number);
  return [must(w), must(h)];
}

const duration = (video: string) =>
  Number(run('ffprobe', ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', video]).stdout);

/**
 * Each frame's ring-pixel count, streamed from ffmpeg at a third of the size.
 */
export async function ringCounts(video: string, ring: readonly [number, number, number]) {
  const [w, h] = size(video);
  const width = 2 * Math.round(w / 6);
  const height = 2 * Math.round(h / 6);
  const frameBytes = width * height * 3;
  const times = run('ffprobe', [
    '-v',
    'error',
    '-select_streams',
    'v:0',
    '-show_entries',
    'frame=pts_time',
    '-of',
    'csv=p=0',
    video,
  ])
    .stdout.split(/\s/)
    .filter(Boolean)
    .map((t) => Number(t.replace(/,$/, '')));
  const counts: number[] = [];
  const decoder = spawn('ffmpeg', [
    '-v',
    'error',
    '-i',
    video,
    '-vf',
    `scale=${width}:${height}`,
    '-fps_mode',
    'passthrough',
    '-f',
    'rawvideo',
    '-pix_fmt',
    'rgb24',
    '-',
  ]);
  const closed = new Promise((done) => decoder.on('close', done));
  let pending = Buffer.alloc(0);
  for await (const chunk of decoder.stdout as AsyncIterable<Buffer>) {
    pending = Buffer.concat([pending, chunk]);
    while (pending.length >= frameBytes) {
      counts.push(ringPixels(pending.subarray(0, frameBytes), ring));
      pending = pending.subarray(frameBytes);
    }
  }
  const code = await closed;
  if (code !== 0) throw new Error(`decoding ${path.basename(video)} failed`);
  return { times: times.slice(0, counts.length), counts };
}

/**
 * The video with the waits between its touches cut (video.ts), or the
 * video itself when no touch shows in it.
 */
export async function cutWaits(video: string, ring: readonly [number, number, number]) {
  const length = duration(video);
  const { times, counts } = await ringCounts(video, ring);
  const stretches = keptStretches(touchSpans(times, counts), length);
  if (!stretches) {
    log(`  ${path.basename(video)}: no drawn touch found (were touches drawn?); keeping its whole length`);
    return video;
  }
  const out = video.replace(/\.mp4$/, '.cut.mp4');
  run('ffmpeg', [
    '-hide_banner',
    '-loglevel',
    'error',
    '-y',
    '-i',
    video,
    '-filter_complex',
    cutFilter(stretches),
    '-map',
    '[cut]',
    '-fps_mode',
    'vfr',
    '-c:v',
    'libx264',
    '-crf',
    '12',
    '-preset',
    'veryfast',
    out,
  ]);
  const kept = stretches.reduce((sum, w) => sum + w.end - w.start, 0);
  log(
    `  ${path.basename(video)}: ${stretches.length} touch stretch(es) kept, ${kept.toFixed(1)} s of ${length.toFixed(1)} s`,
  );
  return out;
}

/**
 * Where a video changes, and the window worth keeping.
 */
function analyse(video: string): { times: number[]; window: Window | null } {
  const probe = run('ffmpeg', ['-hide_banner', '-i', video, '-vf', 'mpdecimate,showinfo', '-f', 'null', '-'], {
    allowFail: true,
  });
  const times = keptTimes(probe.stderr);
  return { times, window: activeWindow(times, duration(video)) };
}

export type Analysis = {
  times: number[];
  window: Window;
};

/**
 * One video to one GIF at `out`.
 */
export function makeGif(video: string, out: string, options: GifOptions): Analysis {
  const { times, window } = analyse(video);
  if (!window) throw new Error('nothing ever changed on screen');
  const finalDelay = finalDelayCs(lastChangeIn(times, window), window.end - window.start);
  run('ffmpeg', [
    '-hide_banner',
    '-loglevel',
    'error',
    '-y',
    '-ss',
    String(window.start),
    '-to',
    String(window.end),
    '-i',
    video,
    '-vf',
    gifFilter(options),
    '-fps_mode',
    'vfr',
    '-final_delay',
    String(finalDelay),
    '-loop',
    '0',
    out,
  ]);
  return { times, window };
}

/**
 * A pair of videos side by side in one GIF at `out`.
 */
export function makeSideBySide(
  before: { video: string; analysis: Analysis },
  after: { video: string; analysis: Analysis },
  out: string,
  options: GifOptions,
) {
  const length = (a: Analysis) => a.window.end - a.window.start;
  const longest = Math.max(length(before.analysis), length(after.analysis));
  const lastChange = Math.max(
    lastChangeIn(before.analysis.times, before.analysis.window),
    lastChangeIn(after.analysis.times, after.analysis.window),
  );
  const aspect = (video: string) => {
    const [w, h] = size(video);
    return h / w;
  };
  run('ffmpeg', [
    '-hide_banner',
    '-loglevel',
    'error',
    '-y',
    '-i',
    before.video,
    '-i',
    after.video,
    '-filter_complex',
    videoSideBySideFilter(
      { ...options, width: options.width * 2 },
      before.analysis.window,
      after.analysis.window,
      FONT,
      Math.max(aspect(before.video), aspect(after.video)),
    ),
    '-fps_mode',
    'vfr',
    '-final_delay',
    String(finalDelayCs(lastChange, longest)),
    '-loop',
    '0',
    out,
  ]);
}

/** One video that can't be made into a GIF is a warning; the rest go on. */
function attempt<T>(what: string, make: () => T): T | null {
  try {
    return make();
  } catch (err) {
    log(`  warning: ${what}: ${err instanceof Error ? err.message : String(err)}`);
    return null;
  }
}

/** The repository the GIFs' links point at: this clone's origin. */
function linkRepo(options: VideoOptions, root: string): string {
  const origin = run('git', ['remote', 'get-url', 'origin'], { cwd: root }).stdout;
  // The GIFs are pushed to this clone's origin: links to another repository
  // would show nothing.
  if (options.repo && /github\.com/.test(origin) && repoFromRemote(origin) !== options.repo) {
    throw new Error(`This clone's origin (${origin.trim()}) isn't ${options.repo}, where the links will point`);
  }
  return must(options.repo ?? repoFromRemote(origin));
}

/** What the two runs' waits and downloads need. */
type Job = { repo: string; videos: VideoSettings; options: VideoOptions; work: string };

/** The after run's videos and the scenarios to make, once it's done. */
function takeAfter({ repo, videos, options: { only }, work }: Job, done: Run) {
  const recorded = downloadVideos(repo, done.id, videos.artifact, mkdtempSync(path.join(work, 'after-')));
  for (const name of (only ?? []).filter((n) => !recorded[n])) {
    log(`  warning: run ${done.id} has no finished recording of ${name}; no GIF of it`);
  }
  const names = Object.keys(recorded)
    .filter((name) => !only || only.includes(name))
    .sort();
  if (names.length === 0) throw new Error('The PR run recorded no GIF scenarios');
  return { done, recorded, names };
}

/** The PR's run and main's, each with its downloaded videos. */
async function recordings(job: Job, head: string) {
  const { repo, videos, options, work } = job;
  const afterId = options.afterRun ?? (await afterRun(repo, videos.workflow, head)).id;
  // A given run has finished: its videos first, so a run with none of
  // them starts nothing on main.
  const early = options.afterRun ? takeAfter(job, await waitForRun(repo, afterId)) : null;
  const beforeId = options.noBefore ? null : (await beforeRun(repo, videos, head)).id;
  if (beforeId) log(`Recording the same scenarios on main: run ${beforeId} (before)…`);
  const [after, beforeDone] = await Promise.all([
    early ?? waitForRun(repo, afterId).then((done) => takeAfter(job, done)),
    beforeId ? waitForRun(repo, beforeId, { justStarted: true }) : Promise.resolve(null),
  ]);
  const beforeVideos = beforeDone
    ? downloadVideos(repo, beforeDone.id, videos.artifact, mkdtempSync(path.join(work, 'before-')))
    : {};
  return { after, beforeDone, beforeVideos };
}

/** Cuts each recording's waits for the test driver, found by its drawn touches. */
async function cutAll(recordings: Record<string, string>[], names: string[], ring: ReturnType<typeof parseColor>) {
  // Only the scenarios kept.
  for (const recorded of recordings) {
    for (const name of names.filter((n) => recorded[n])) {
      try {
        recorded[name] = await cutWaits(must(recorded[name]), ring);
      } catch (err) {
        log(
          `  warning: ${name}: cutting its waits failed (${err instanceof Error ? err.message : String(err)}); keeping it whole`,
        );
      }
    }
  }
}

type Videos = { before: Record<string, string>; after: Record<string, string> };

/** One scenario's GIFs, each added to `files`. Null when there is no "after" GIF. */
function scenarioGifs(
  name: string,
  videos: Videos,
  { options, work, files }: { options: VideoOptions; work: string; files: [string, string][] },
): Published | null {
  const named = gifNames(name);
  const dir = String(options.pr);
  const gif = (side: 'before' | 'after') => {
    const video = must(videos[side][name]);
    const out = path.join(work, named[side]);
    const analysis = attempt(`${name} (${side})`, () => makeGif(video, out, options));
    if (!analysis) return null;
    files.push([`${dir}/${named[side]}`, out]);
    return { video, analysis };
  };
  const after = gif('after');
  if (!after) return null;
  let before: ReturnType<typeof gif> = null;
  if (videos.before[name]) before = gif('before');
  else if (!options.noBefore) log(`  ${name}: main has no recording of it (a new scenario?); after only`);
  let sideBySide: string | null = null;
  if (options.sideBySide && before) {
    const out = path.join(work, named.side);
    const joined = before;
    if (attempt(`${name} (side by side)`, () => (makeSideBySide(joined, after, out, options), true))) {
      files.push([`${dir}/${named.side}`, out]);
      sideBySide = `${dir}/${named.side}`;
    }
  }
  return { name, before: before ? `${dir}/${named.before}` : null, after: `${dir}/${named.after}`, sideBySide };
}

/** Copies the GIFs into `--out`, a folder a scenario, publishing nothing. */
function keepLocal(out: string, files: [string, string][], scenarios: Published[]) {
  for (const [file, local] of files) {
    const name = (scenarios.find((s) => [s.before, s.after, s.sideBySide].includes(file)) as Published).name;
    mkdirSync(path.join(out, name), { recursive: true });
    copyFileSync(local, path.join(out, name, path.posix.basename(file)));
  }
  log(`GIFs for ${scenarios.length} scenario(s) left in ${out}/, nothing published`);
}

/** Warns of each published GIF that isn't served. */
function checkServed(repo: string, sha: string, files: [string, string][]) {
  for (const [file] of files) {
    const args = ['-s', '-o', '/dev/null', '-w', '%{http_code}', rawUrl(repo, sha, file)];
    const status = run('curl', args, { allowFail: true }).stdout;
    if (status !== '200') log(`  warning: ${file} answered ${status}`);
  }
}

// `--after-run`, `--head` and `--only` are pr-gif-attach.yml's: `--head` pins the recorded commit despite
// newer pushes. `gif.videos` gives workflow, artifact, inputs and ring color.
export async function main(argv: readonly string[], { root, settings }: { root: string; settings: GifSettings }) {
  const { videos } = settings;
  const options = parseVideoArgs(argv, videos);
  const ring = parseColor(videos.ringColor);
  const repo = linkRepo(options, root);
  if (options.sideBySide && !/\sdrawtext\s/.test(run('ffmpeg', ['-hide_banner', '-filters']).stdout)) {
    throw new Error('--side-by-side labels each side with drawtext, which this ffmpeg lacks (build it with freetype)');
  }
  const { pr } = options;
  const head = options.head ?? ghJson<{ head: { sha: string } }>([`repos/${repo}/pulls/${pr}`]).head.sha;
  const work = mkdtempSync(path.join(tmpdir(), `pr-gifs-${pr}-`));
  try {
    log(`PR #${pr} at ${head.slice(0, 7)}: waiting for its ${videos.workflow} run (after)…`);
    const { after, beforeDone, beforeVideos } = await recordings({ repo, videos, options, work }, head);
    const { done: afterDone, recorded: afterVideos, names } = after;
    await cutAll([afterVideos, beforeVideos], names, ring);

    const files: [string, string][] = [];
    const scenarios = names
      .map((name) => scenarioGifs(name, { before: beforeVideos, after: afterVideos }, { options, work, files }))
      .filter((s) => s !== null);
    if (scenarios.length === 0) throw new Error('No GIF could be made');

    for (const [file, local] of files) {
      const note = sizeNote(file, statSync(local).size);
      if (note.includes('over 5 MB')) log(`  warning: ${note}`);
    }
    if (options.out) {
      keepLocal(options.out, files, scenarios);
      return;
    }
    const sha = publishFiles(gitIn(root), files, {
      message: `Add PR #${pr}'s GIFs\n\nFrom ${videos.workflow} runs ${afterDone.id}${beforeDone ? ` and ${beforeDone.id}` : ''}, made by jbhirsh/ci's gif/videos.ts.`,
      branch: settings.branch,
      push: true,
      log,
    });
    checkServed(repo, sha, files);
    process.stdout.write(`${markdownTable(repo, sha, scenarios, { width: settings.cellWidth })}\n`);
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}
