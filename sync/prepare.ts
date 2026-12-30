// What a sync run would change in an app, worked out from the manifest with no token.

import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { SETTINGS_FILE } from '../lib/app.ts';
import { problems as templateProblems } from '../pr-template/structure.ts';
import { addCompanions, formatSettings } from './companion.ts';
import { APPS, CI_ROOT, loadManifest, resolve } from './manifest.ts';
import { changesFor, report } from './plan.ts';
import type { Resolved } from './manifest.ts';
import type { Change } from './plan.ts';
import { gitIn } from './git.ts';
import type { Git } from './git.ts';

/** The PR template, whose shape is checked before it is synced. */
const TEMPLATE = '.github/pull_request_template.md';

/**
 * The app a run is for, checked: one of the manifest's apps.
 */
export function appOf(value: string | undefined) {
  if (!value || !APPS.includes(value)) {
    throw new Error(`the app must be one of ${APPS.join(', ')}, not "${value ?? ''}"`);
  }
  return value;
}

/**
 * A commit SHA from the environment, checked.
 */
export function shaOf(value: string | undefined, name: string) {
  if (!value || !/^[0-9a-f]{40}$/.test(value)) throw new Error(`${name} must be a full commit SHA`);
  return value;
}

/**
 * What is wrong with the files the sync would write, checked first: the template's shape. This
 * repo's CI must have linted the workflows (sync/content.test.ts). The sync imports no package, so
 * its jobs install none.
 */
export function contentProblems(files: Resolved[], ciRoot: string): string[] {
  return files
    .filter((file) => file.path === TEMPLATE)
    .flatMap((file) =>
      templateProblems(readFileSync(path.join(ciRoot, file.source), 'utf8')).map((p) => `${file.source}: ${p}`),
    );
}

/**
 * An app's settings, from its ci.json's text ('' when it has none).
 */
function settingsOf(text: string): Record<string, unknown> {
  if (text.trim() === '') return {};
  const value: unknown = JSON.parse(text);
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new Error(`${SETTINGS_FILE} must hold an object`);
  }
  return value as Record<string, unknown>;
}

/**
 * What the sync would change in an app, read through `readApp`, refusing
 * content that fails its checks.
 */
export function planFor({
  app,
  ciRoot,
  readApp,
}: {
  app: string;
  ciRoot: string;
  readApp: (file: string) => Buffer | null;
}) {
  const files = resolve(loadManifest(ciRoot), app);
  const found = contentProblems(files, ciRoot);
  if (found.length > 0) {
    throw new Error(`refusing to sync files that fail their checks:\n  - ${found.join('\n  - ')}`);
  }
  const settingsText = readApp(SETTINGS_FILE)?.toString('utf8') ?? '';
  const changes = changesFor(
    files,
    (source) => readFileSync(path.join(ciRoot, source)),
    readApp,
    settingsOf(settingsText),
    (loadManifest(ciRoot).retired ?? []).filter((entry) => entry.apps.includes(app)),
  );
  return { changes, settingsText };
}

/**
 * The app's ci.json after each change that adds companions, by the change's
 * path, the companions accumulating in commit order.
 */
async function settingsAfter(
  changes: Change[],
  settingsText: string,
  format: (text: string) => Promise<string> | string,
): Promise<Record<string, string>> {
  const out: Record<string, string> = {};
  let text = settingsText;
  for (const change of changes) {
    if (change.companions.length === 0) continue;
    text = await format(addCompanions(text, change.companions));
    out[change.path] = text;
  }
  return out;
}

// -------------------------------------------------------------- prepare

/**
 * A reader of an app's checkout on disk. It refuses a file that isn't UTF-8 text, which publish
 * would read lossily.
 */
export function diskReader(root: string, app: string): (file: string) => Buffer | null {
  return (file) => {
    let bytes: Buffer;
    try {
      bytes = readFileSync(path.join(root, file));
    } catch {
      return null;
    }
    if (!Buffer.from(bytes.toString('utf8'), 'utf8').equals(bytes)) throw notText(file, app);
    return bytes;
  };
}

/**
 * The tokenless step, the only one running app code. For companions, it installs the app's Prettier
 * without install scripts. It writes prepared.json, publish's artifact.
 *
 * @param env APP, APP_ROOT, SYNC_OUT
 * @param deps tests' `ciRoot` and `git`
 * @returns what to print
 */
export async function prepare(
  env: Record<string, string | undefined>,
  {
    install,
    format = formatSettings,
    ciRoot = CI_ROOT,
    git = gitIn,
  }: {
    install: (root: string) => void;
    format?: (text: string, root: string) => Promise<string>;
    ciRoot?: string;
    git?: (cwd: string) => Git;
  },
): Promise<string[]> {
  const app = appOf(env.APP);
  const root = path.resolve(env.APP_ROOT ?? '.');
  const out = env.SYNC_OUT;
  if (!out) throw new Error('SYNC_OUT names no folder');
  const readApp = diskReader(root, app);
  const { changes, settingsText } = planFor({
    app,
    ciRoot,
    readApp,
  });
  const appSha = git(root)(['rev-parse', 'HEAD']).trim();
  const needs = changes.some((change) => change.companions.length > 0);
  if (needs) install(root);
  const settings = await settingsAfter(changes, settingsText, (text) => format(text, root));
  mkdirSync(out, { recursive: true });
  writeFileSync(path.join(out, 'prepared.json'), JSON.stringify({ appSha, settings }));
  return report(app, changes, env.CI_SHA ?? 'HEAD');
}

// -------------------------------------------------------------- publish

/**
 * What prepare left, checked where it enters the step with the token. It is data: only its ci.json
 * texts are used, each guarded, while its commit is main's head.
 */
export function readPrepared(file: string): { appSha: string; settings: Record<string, string> } {
  let text: string;
  try {
    text = readFileSync(file, 'utf8');
  } catch {
    throw new Error(`${file} is missing: the Prepare job for this app failed or was skipped, so its log says why.`);
  }
  const value: unknown = JSON.parse(text);
  const v = value as { appSha?: unknown; settings?: unknown };
  if (typeof value !== 'object' || value === null || typeof v.appSha !== 'string') {
    throw new Error(`${file} is not what prepare writes`);
  }
  const settings = v.settings;
  if (
    typeof settings !== 'object' ||
    settings === null ||
    Array.isArray(settings) ||
    !Object.values(settings as Record<string, unknown>).every((text) => typeof text === 'string')
  ) {
    throw new Error(`${file}: settings must map paths to text`);
  }
  return {
    appSha: shaOf(v.appSha, 'prepared.json appSha'),
    settings: settings as Record<string, string>,
  };
}

/**
 * Why a synced file of the app can't be compared: it isn't UTF-8 text.
 */
export function notText(file: string, app: string) {
  return new Error(
    `${file} in jbhirsh/${app} is not UTF-8 text: the sync holds only text files, so replace it in the app.`,
  );
}
