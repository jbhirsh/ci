// Checks, without recording, browser or ffmpeg, that the GIF tool can run for
// an app (read-only):
//
//     node gif/selftest.ts <app checkout>
//
// Exits non-zero naming each problem. WebKit itself can't be checked:
// `npx playwright install --with-deps webkit` installs it.

import { existsSync, statSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { appConfig, appPlaywright } from '../lib/app.ts';
import { loadModule, scenarioFiles, scenarioProblems, setupProblems } from './scenario.ts';
import { parseSettings } from './settings.ts';
import type { GifSettings } from './settings.ts';

/**
 * The first Playwright release recordFrames is known to work with: its
 * page.screencast sends frames (onFrame, size, quality).
 */
const SCREENCAST_SINCE = [1, 64];

/**
 * The app's Playwright release, from playwright-core's package.json (which
 * both `@playwright/test` and `playwright` install).
 */
function playwrightVersion(root: string): number[] {
  const require = createRequire(path.join(root, 'package.json'));
  const { version } = require('playwright-core/package.json') as { version: string };
  return version.split('.').map(Number);
}

// It checks settings, the page builder (not run), setup and scenario shapes, and Playwright with
// page.screencast. For `ci-videos`, only a Maestro flow in the folder.

/**
 * The problems found in the app at `root`, saying what it checked to `log`.
 */
export async function selftest(root: string, log: (line: string) => void = console.log): Promise<string[]> {
  const problems: string[] = [];
  let raw: Record<string, unknown>;
  let settings: GifSettings;
  try {
    raw = appConfig('gif', root);
    settings = parseSettings(raw);
  } catch (error) {
    return [`settings: ${error instanceof Error ? error.message : String(error)}`];
  }
  if (Object.keys(raw).length === 0) {
    log('gif: no gif settings; the defaults parse, nothing more to check');
    return problems;
  }
  log(`gif: settings parse (source ${settings.source})`);
  // A ci-videos app's flows run on its own CI: only the watched folder is checked.
  if (settings.source === 'ci-videos') return flowProblems(root, settings.scenarios, log);
  if (settings.page) {
    if (statSync(path.join(root, settings.page), { throwIfNoEntry: false })?.isFile())
      log(`gif: page builder ${settings.page} is there`);
    else problems.push(`gif.page: no file ${settings.page}`);
  }
  if (settings.setup) problems.push(...(await setupModuleProblems(root, settings.setup, log)));
  if (settings.scenarios) problems.push(...(await loadProblems(root, settings.scenarios, log, problems.length === 0)));
  problems.push(...(await playwrightProblems(root, log)));
  return problems;
}

const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error));

/** A ci-videos app's watched folder (pr-gif-attach.yml) must hold a flow. */
function flowProblems(root: string, dir: string | undefined, log: (line: string) => void): string[] {
  if (!dir) return [];
  if (!existsSync(path.join(root, dir))) return [`gif.scenarios: no folder ${dir}`];
  const flows = scenarioFiles(dir, root, 'ci-videos');
  if (flows.length === 0) return [`gif.scenarios: no flow in ${dir}`];
  log(`gif: ${flows.length} flow(s) in ${dir}`);
  return [];
}

async function setupModuleProblems(root: string, file: string, log: (line: string) => void): Promise<string[]> {
  try {
    const module = await loadModule(file, root);
    const found = setupProblems(module.default);
    if (found.length === 0) log(`gif: setup module ${file} loads`);
    return found.map((p) => `${file}: ${p}`);
  } catch (error) {
    return [`${file}: ${messageOf(error)}`];
  }
}

/** One scenario file's problems, and whether it is a scenario that loads. */
async function scenarioFile(root: string, file: string, log: (line: string) => void) {
  try {
    const module = await loadModule(file, root);
    if (!('default' in module)) {
      log(`gif: ${file} is a helper (no default export)`);
      return { found: [], loads: false };
    }
    const found = scenarioProblems(module.default).map((p) => `${file}: ${p}`);
    return { found, loads: found.length === 0 };
  } catch (error) {
    return { found: [`${file}: ${messageOf(error)}`], loads: false };
  }
}

/** Every scenario must load, and there must be one. `clean`: nothing else has gone wrong yet. */
async function loadProblems(root: string, dir: string, log: (line: string) => void, clean: boolean): Promise<string[]> {
  if (!existsSync(path.join(root, dir))) return [`gif.scenarios: no folder ${dir}`];
  const problems: string[] = [];
  let count = 0;
  for (const file of scenarioFiles(dir, root)) {
    const { found, loads } = await scenarioFile(root, file, log);
    problems.push(...found);
    if (loads) count += 1;
  }
  if (count === 0 && clean && problems.length === 0) return [`gif.scenarios: no scenario in ${dir}`];
  log(`gif: ${count} scenario(s) in ${dir} load`);
  return problems;
}

/** The app's Playwright must have WebKit and page.screencast. */
async function playwrightProblems(root: string, log: (line: string) => void): Promise<string[]> {
  const problems: string[] = [];
  try {
    const { webkit } = await appPlaywright(root);
    const version = playwrightVersion(root);
    const [major, minor] = version;
    const [needMajor, needMinor] = SCREENCAST_SINCE;
    if (typeof webkit?.launch !== 'function') {
      problems.push("the app's Playwright has no webkit.launch");
    } else if (major < needMajor || (major === needMajor && minor < needMinor)) {
      problems.push(
        `the app's Playwright ${version.join('.')} predates page.screencast's frames: update it to ${SCREENCAST_SINCE.join('.')} or later`,
      );
    } else {
      log(`gif: the app's Playwright ${version.join('.')} resolves, with WebKit and page.screencast`);
    }
  } catch (error) {
    problems.push(`Playwright: ${messageOf(error)}`);
  }
  return problems;
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  const root = path.resolve(process.argv[2] ?? '.');
  const problems = await selftest(root);
  for (const problem of problems) console.error(`gif selftest: ${problem}`);
  process.exitCode = problems.length > 0 ? 1 : 0;
}
