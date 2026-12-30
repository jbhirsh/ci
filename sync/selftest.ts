// Self-test of the sync manifest: `node sync/selftest.ts <app dir>`. It fails on manifest errors.
// App state fails it only where the sync couldn't write: better here than in the app's PR.
//
// A difference never fails it: that is the sync's job. For a named app (APP_NAME, or its
// GITHUB_REPOSITORY), only its entries are checked and the dry run printed.

import { readFileSync } from 'node:fs';
import path from 'node:path';
import { appSettings, SETTINGS_FILE } from '../lib/app.ts';
import { APPS, CI_ROOT, companionProblem, loadManifest, lstatOrNull, resolve } from './manifest.ts';
import { changesFor, report } from './plan.ts';
import type { Manifest } from './manifest.ts';
import { isMain } from '../lib/entry.ts';

/**
 * The app the self-test is for, or undefined when none is named. CI's "Against <app>" jobs run
 * here, whose name is no app's, so they pass APP_NAME.
 */
export function appName(env: Record<string, string | undefined> = process.env): string | undefined {
  if (env.APP_NAME) {
    if (!APPS.includes(env.APP_NAME)) {
      throw new Error(`APP_NAME "${env.APP_NAME}" is not one of ${APPS.join(', ')}`);
    }
    return env.APP_NAME;
  }
  const repo = env.GITHUB_REPOSITORY?.split('/')[1];
  return repo && APPS.includes(repo) ? repo : undefined;
}

/**
 * Why a synced path can't be written in the app, or null. Either a link or file sits where a folder
 * belongs, or the path isn't a file. Absent is fine.
 *
 * @param root the app's checkout
 * @param file a synced path, relative
 */
function pathProblem(root: string, file: string): string | null {
  const segments = file.split('/');
  for (let i = 1; i <= segments.length; i++) {
    const at = segments.slice(0, i).join('/');
    const found = lstatOrNull(path.join(root, at));
    if (!found) return null;
    if (i < segments.length) {
      if (found.isSymbolicLink()) return `${at} is a link in the app, on the way to ${file}`;
      if (!found.isDirectory()) return `${at} is a file in the app, on the way to ${file}`;
    } else if (!found.isFile()) {
      return `${file} is not a regular file in the app`;
    }
  }
  return null;
}

/**
 * The app's `.github/ci.json`, with its file name on a JSON error.
 */
function settingsOf(root: string): Record<string, unknown> {
  try {
    return appSettings(root);
  } catch (error) {
    if (!(error instanceof SyntaxError)) throw error;
    throw new Error(`${SETTINGS_FILE} is not JSON: ${error.message}`, { cause: error });
  }
}

/**
 * @param root the app's checkout
 * @param app the app it is, when known
 * @param manifest this repo's manifest, unless a test brings its own
 * @param ciRoot the checkout its sources are read from
 * @returns what to print; throws on the first problem
 */
export function selftest(
  root: string,
  app?: string,
  manifest: Manifest = loadManifest(),
  ciRoot: string = CI_ROOT,
): string[] {
  const files = app ? resolve(manifest, app) : manifest.files;
  const settings = settingsOf(root);
  const problems = files.flatMap(({ path: file, companions }) => [
    pathProblem(root, file),
    ...companions.map(({ key }) => companionProblem(settings, key)),
  ]);
  const found = [...new Set(problems.filter((problem) => problem !== null))];
  if (found.length > 0) throw new Error(found.join('; '));
  if (!app) {
    return [`sync: ${files.length} synced files (no app named, so every entry) fit this checkout.`];
  }
  const readApp = (file: string) =>
    lstatOrNull(path.join(root, file))?.isFile() ? readFileSync(path.join(root, file)) : null;
  const changes = changesFor(
    resolve(manifest, app),
    (source) => readFileSync(path.join(ciRoot, source)),
    readApp,
    settings,
  );
  return [
    `sync: ${app} holds ${files.length} synced files; they fit this checkout.`,
    ...report(app, changes, 'HEAD').map((line) => `sync: ${line}`),
  ];
}

/**
 * Runs the self-test on the app at `argv[0]` and returns the exit code.
 */
export function cli(
  argv: string[],
  log: (line: string) => void = console.log,
  env: Record<string, string | undefined> = process.env,
): number {
  try {
    for (const line of selftest(path.resolve(argv[0] ?? '.'), appName(env))) log(line);
    return 0;
  } catch (error) {
    log(`sync self-test failed: ${error instanceof Error ? error.message : String(error)}`);
    return 1;
  }
}

if (isMain(import.meta.url)) {
  process.exitCode = cli(process.argv.slice(2));
}
