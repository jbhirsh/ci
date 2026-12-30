// A PR's before/after GIFs in one command, via the app's `npm run gif`, which
// clones this repo to ../ci:
//
//     node ../ci/gif/cli.ts <scenario> [options]      (options.ts lists them)
//
// Apps name this path, so moving it breaks them. Old bootstraps prefer cli.mjs
// when it exists (ci#180). Needs Node 22.18+.
//
// Ctrl-C cleans up servers, worktrees and work files. `ci-videos` apps hand
// over to videos.ts.

import { mkdirSync, mkdtempSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { appPlaywright, appRoot } from '../lib/app.ts';
import { addBaseTree, build, git, serve, stopServers } from './build.ts';
import { checkFfmpeg, framesToGif, sideBySide } from './ffmpeg.ts';
import { hold } from './hold.ts';
import { clickInShot } from './in-shot.ts';
import { click, drag, glide, scroll, swipe } from './moves.ts';
import { defaultWidth, parseOptions, scenarioName } from './options.ts';
import { gitIn, gifNames, markdownTable, publishFiles, repoFromRemote, sizeNote } from './publish.ts';
import { recordFrames, showPointer, waitForPictures, waitForStill } from './record.ts';
import { PAGE_ORIGIN, routePage } from './route.ts';
import { HELPER_EXIT, loadModule, scenarioProblems, setupProblems } from './scenario.ts';
import { loadSettings } from './settings.ts';
import { main as videosMain } from './videos.ts';
import type { ChildProcess } from 'node:child_process';
import type { OptionSpecs, Options } from './options.ts';
import type { GifSettings } from './settings.ts';
import type { Clip } from './timeline.ts';
import type { Browser, Page } from 'playwright';
import { isMain } from '../lib/entry.ts';
import { must } from '../lib/must.ts';

export type Side = 'before' | 'after';

/** What a scenario's functions get as `gif`. */
export type Helpers = {
  glide: typeof glide;
  click: typeof click;
  /** scrolls to a control if it needs to, waits for it to stop, and clicks it */
  clickInShot: typeof clickInShot;
  /** holds the picture for viewers, the one pause a scenario may take */
  hold: typeof hold;
  drag: typeof drag;
  scroll: typeof scroll;
  swipe: typeof swipe;
  /** which build, for a scenario that differs on main */
  side: Side;
  origin: string;
};

/** A scenario module's default export (scenario.ts). */
export type Scenario = {
  /** names the GIFs, `<name>-before.gif` and so on; the file's name by default */
  name?: string;
  /** where the page opens, from the site's root (`/`) */
  path?: string;
  /** the browser window; the `gif.viewport` setting by default */
  viewport?: { width: number; height: number };
  /** `light` by default */
  colorScheme?: 'light' | 'dark';
  /** what's recorded, in CSS pixels, or worked out from the loaded page; the window by default */
  clip?: Clip | ((page: Page) => Promise<Clip>);
  /** each GIF's width in pixels; the window's, up to 700 */
  width?: number;
  /** before the page opens: stubs, sign-in flags */
  setup?: (page: Page, gif: Helpers) => Promise<void>;
  /** once open, before recording: wait to settle, place the pointer */
  ready?: (page: Page, gif: Helpers) => Promise<void>;
  /** what's recorded: moves.ts's gestures with pauses, and page.keyboard */
  play: (page: Page, gif: Helpers) => Promise<void>;
};

/** What a setup module's functions get. */
export type SetupContext = {
  side: Side;
  origin: string;
  options: Record<string, string | boolean | undefined>;
  root: string;
};

/** A setup module's default export (scenario.ts). */
export type Setup = {
  /** more command-line options, as `util.parseArgs` takes them, handed back in `ctx.options` */
  options?: OptionSpecs;
  /** the scenario's own routes win over these, as Playwright tries the newest first */
  beforeSetup?: (page: Page, ctx: SetupContext) => Promise<void>;
  /** routes that win over the scenario's */
  afterSetup?: (page: Page, ctx: SetupContext) => Promise<void>;
  /** once ready and again after recording: throw to refuse, say for a missing photo */
  check?: (page: Page, ctx: SetupContext) => Promise<void>;
};

/**
 * Loads the module `file` and checks its default export, saying what's
 * wrong with it.
 */
async function loadChecked(file: string, root: string, problemsOf: (value: unknown) => string[]): Promise<unknown> {
  const module = await loadModule(file, root);
  const problems = problemsOf(module.default);
  if (problems.length > 0) throw new Error(`pr-gif: ${file}: ${problems.join('; ')}`);
  return module.default;
}

// Each side: context, setup hooks around scenario.setup, open, ready, pictures,
// setup.check, still, record, play, still, stop, setup.check. Service workers are blocked,
// as they beat page.route.

/**
 * Plays the scenario against the build at `origin`, leaving its frames in
 * `frames`. Given `dir` (a page the repo built itself), the context serves
 * it at `origin` (PAGE_ORIGIN) by routing.
 */
export async function recordSide({
  browser,
  scenario,
  setup,
  side,
  origin,
  frames,
  options,
  settings,
  root,
  dir,
}: {
  browser: Browser;
  scenario: Scenario;
  setup: Setup;
  side: Side;
  origin: string;
  frames: string;
  options: Options;
  settings: GifSettings;
  root: string;
  dir?: string;
}) {
  const context = await browser.newContext({
    viewport: scenario.viewport ?? settings.viewport,
    deviceScaleFactor: options.scale,
    colorScheme: scenario.colorScheme ?? 'light',
    reducedMotion: 'no-preference',
    serviceWorkers: 'block',
  });
  try {
    if (dir) await routePage(context, dir);
    await showPointer(context);
    const page = await context.newPage();
    const ctx: SetupContext = { side, origin, options: options.app, root };
    const gif: Helpers = { glide, click, clickInShot, drag, hold, scroll, swipe, side, origin };
    await setup.beforeSetup?.(page, ctx);
    await scenario.setup?.(page, gif);
    await setup.afterSetup?.(page, ctx);
    await page.goto(origin + (scenario.path ?? '/'));
    await scenario.ready?.(page, gif);
    await waitForPictures(page);
    await setup.check?.(page, ctx);
    const viewport = scenario.viewport ?? settings.viewport;
    const clip =
      typeof scenario.clip === 'function' ? await scenario.clip(page) : (scenario.clip ?? { x: 0, y: 0, ...viewport });
    await waitForStill(page);
    const stop = await recordFrames(page, clip, frames, { fps: options.fps });
    try {
      await scenario.play(page, gif);
      await waitForStill(page);
    } finally {
      const { sent, stills, seconds } = await stop();
      console.log(`pr-gif: ${side}: ${sent} frames painted over ${seconds.toFixed(1)} s, ${stills} kept`);
    }
    await setup.check?.(page, ctx);
  } finally {
    await context.close();
  }
}

type Step = { side: Side; dist: string; tree: string };

/** What a run has started, so it can be put away however it ends. */
type Started = {
  servers: ChildProcess[];
  trees: string[];
  browser?: Browser;
  /** an interruption is putting things away */
  stopping: boolean;
};

/** What the steps of one recording share. */
type Recording = {
  root: string;
  work: string;
  options: Options;
  settings: GifSettings;
  started: Started;
  sides: Step[];
};

/** Puts away what `started` holds. Each step alone, so one failure can't stop the rest or hide the original error. */
async function cleanUp({ root, work, options, started }: Recording) {
  await stopServers(started.servers);
  await started.browser?.close().catch(() => {});
  for (const tree of started.trees) {
    try {
      git(root, 'worktree', 'remove', '--force', tree);
    } catch {
      // Gone already.
    }
  }
  if (options.keep) console.log(`pr-gif: kept ${work}`);
  else rmSync(work, { recursive: true, force: true });
}

/** The sides to record: "before" from a worktree of --base, unless --after-only, then "after". */
function chooseSides({ root, work, options, started, sides }: Recording) {
  if (!options.afterOnly) {
    const tree = path.join(work, 'base');
    addBaseTree(root, options.base, tree);
    started.trees.push(tree);
    sides.push({ side: 'before', dist: path.join(work, 'dist-before'), tree });
  }
  sides.push({ side: 'after', dist: path.join(work, 'dist-after'), tree: root });
}

/** Passes on a side's failure, unless it's "before" and --before-may-fail says to go on with "after" alone. */
function failed({ options, started, sides }: Recording, side: Side, error: unknown) {
  if (started.stopping || side !== 'before' || !options.beforeMayFail) throw error;
  console.warn(
    `pr-gif: "before" failed (${error instanceof Error ? error.message : String(error)}); "after" alone, as for a screen main doesn't have`,
  );
  sides.splice(
    sides.findIndex((s) => s.side === 'before'),
    1,
  );
}

function buildSides(job: Recording) {
  const { root, options, settings, sides } = job;
  for (const { side, dist, tree } of [...sides]) {
    try {
      build({ root, cwd: tree, outDir: dist, mode: options.mode, settings: settings.build, page: settings.page });
    } catch (error) {
      failed(job, side, error);
    }
  }
}

async function launch(root: string) {
  const { webkit } = await appPlaywright(root);
  // Ctrl-C is this script's to handle: Playwright's own would close the
  // browser under the cleanup above. Playwright's own WebKit, always: a
  // machine's PLAYWRIGHT_CHROMIUM_EXECUTABLE is no use to it.
  return webkit.launch({ handleSIGINT: false, handleSIGTERM: false }).catch((error: unknown) => {
    throw new Error("pr-gif: WebKit didn't start. Install it with: npx playwright install --with-deps webkit", {
      cause: error,
    });
  });
}

/** Records each side that built, in `work`/frames-<side>. */
async function recordSides(job: Recording, scenario: Scenario, setup: Setup) {
  const { root, work, options, settings, started, sides } = job;
  const browser = await launch(root);
  started.browser = browser;
  for (const { side, dist } of [...sides]) {
    try {
      const { host } = settings;
      const origin = settings.page ? PAGE_ORIGIN : await serve({ root, outDir: dist, host, servers: started.servers });
      console.log(`pr-gif: recording ${side} at ${origin}`);
      const frames = path.join(work, `frames-${side}`);
      const dir = settings.page ? dist : undefined;
      await recordSide({ browser, scenario, setup, side, origin, frames, options, settings, root, dir });
    } catch (error) {
      failed(job, side, error);
    } finally {
      await stopServers(started.servers);
    }
  }
}

/** Makes the GIFs in `out`, returning their names. */
function makeGifs(job: Recording, scenario: Scenario, files: ReturnType<typeof gifNames>, out: string): string[] {
  const { work, options, settings, sides } = job;
  const viewportWidth = (scenario.viewport ?? settings.viewport).width;
  if (options.sideBySide) {
    const width = options.width ?? defaultWidth(viewportWidth, true);
    sideBySide(path.join(work, 'frames-before'), path.join(work, 'frames-after'), path.join(out, files.side), {
      width,
    });
    return [files.side];
  }
  const width = options.width ?? scenario.width ?? defaultWidth(viewportWidth, false);
  return sides.map(({ side }) => {
    framesToGif(path.join(work, `frames-${side}`), path.join(out, files[side]), { width });
    return files[side];
  });
}

/** Pushes the GIFs to --dir, and prints the table for the PR's description. */
function publish(
  job: Recording,
  { name, repo, out, made }: { name: string; repo: string; out: string; made: string[] },
  dir: string,
) {
  const { root, options, settings, sides } = job;
  const files = gifNames(name);
  const head = git(root, 'rev-parse', '--short', 'HEAD');
  const from = sides.some((s) => s.side === 'before') ? `${options.base} and ${head}` : head;
  const sha = publishFiles(
    gitIn(root),
    made.map((file) => [`${dir}/${file}`, path.join(out, file)] as const),
    {
      message: `Add the ${name} GIFs for ${dir}\n\nRecorded from local builds of ${from} (with any uncommitted changes) by jbhirsh/ci's gif/cli.ts.`,
      branch: options.branch,
      push: options.push,
    },
  );
  const at = (file: string) => (made.includes(file) ? `${dir}/${file}` : null);
  const table = markdownTable(
    repo,
    sha,
    [{ name, before: at(files.before), after: at(files.after), sideBySide: at(files.side) }],
    { width: settings.cellWidth, base: options.base.replace(/^(origin|upstream)\//, '') },
  );
  console.log(`\nFor the PR description:\n\n${table}\n`);
}

// Builds "before" (--base) and "after", plays in the app's Playwright WebKit, and writes
// pr-gif/<name>/. `gif.page` repos route http://gif.test, so nothing listens. Look through the GIFs
// before publishing.
export async function main(argv: readonly string[]) {
  const root = appRoot();
  const settings = loadSettings(root);
  if (settings.source === 'ci-videos') return videosMain(argv, { root, settings });
  const setup = (settings.setup ? await loadChecked(settings.setup, root, setupProblems) : {}) as Setup;
  const options = parseOptions(argv, { settings, appOptions: setup.options });
  // A scenarios-folder helper (no default export) has nothing to record: skip
  // it, as selftest.ts does.
  if (!('default' in (await loadModule(options.scenario, root)))) {
    console.log(`pr-gif: ${options.scenario} is a helper (no default export): nothing to record`);
    process.exitCode = HELPER_EXIT;
    return;
  }
  checkFfmpeg(options.sideBySide);
  const scenario = (await loadChecked(options.scenario, root, scenarioProblems)) as Scenario;
  const name = scenarioName(options.scenario, scenario.name);
  const files = gifNames(name);
  // Before anything is built, so a remote it can't read stops the run first.
  const repo = options.dir ? (options.repo ?? repoFromRemote(git(root, 'remote', 'get-url', 'origin'))) : '';
  const out = path.join(root, 'pr-gif', name);
  mkdirSync(out, { recursive: true });

  const work = mkdtempSync(path.join(tmpdir(), 'pr-gif-'));
  const started: Started = { servers: [], trees: [], stopping: false };
  const job: Recording = { root, work, options, settings, started, sides: [] };
  // A second call awaits the first.
  let cleaning: Promise<void> | undefined;
  const tidy = () => (cleaning ??= cleanUp(job));
  const interrupted = (signal: string) => {
    started.stopping = true;
    void tidy().finally(() => process.exit(signal === 'SIGINT' ? 130 : 143));
  };
  process.once('SIGINT', interrupted);
  process.once('SIGTERM', interrupted);
  try {
    chooseSides(job);
    buildSides(job);
    await recordSides(job, scenario, setup);
    const made = makeGifs(job, scenario, files, out);
    for (const file of made) {
      const note = sizeNote(path.join(out, file), statSync(path.join(out, file)).size);
      if (note.includes('over 5 MB')) console.warn(note);
      else console.log(note);
    }
    console.log('pr-gif: look through them before publishing.');
    if (options.dir) publish(job, { name, repo: must(repo), out, made }, options.dir);
  } catch (error) {
    // What an interruption breaks on its way out (a page closed under a
    // step) is no news.
    if (!started.stopping) throw error;
  } finally {
    await tidy();
    process.off('SIGINT', interrupted);
    process.off('SIGTERM', interrupted);
  }
}

/** Runs `run` (main) and turns a failure into its message, its cause's, and exit code 1. */
export async function runEntry(argv: readonly string[], run: (argv: readonly string[]) => Promise<unknown> = main) {
  try {
    await run(argv);
  } catch (error) {
    console.error(error instanceof Error ? error.message : error);
    if (error instanceof Error && error.cause instanceof Error) console.error(error.cause.message);
    process.exitCode = 1;
  }
}

// Run as a script: import.meta.main, or Node's argv path (Node 23.6 to 24.1, or
// in-process tests).
if (import.meta.main || isMain(import.meta.url)) {
  await runEntry(process.argv.slice(2));
}
