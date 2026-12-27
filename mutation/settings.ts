// The app's optional mutation settings (`.github/ci.json`'s `mutation` key) and their Stryker
// config. Every key is checked here. An unknown one is refused, so a typo can't silently fall back
// to a default. The `Settings` type says what each does.
//
// `node settings.ts` writes them as step outputs for the composite actions.

import path from 'node:path';
import { setOutput } from '../lib/actions.ts';
import { appConfig, appRoot } from '../lib/app.ts';
import { isRecord, readText } from './report.ts';
import { isMain } from '../lib/entry.ts';

export type Settings = {
  /** Its `mutate` globs are the one list of what is mutated, for PRs and sweeps. */
  strykerConfig: string;
  /**
   * Globs Stryker's setup rests on, besides its config and `.github/ci.json`. A PR with nothing to
   * mutate that changes one runs the smoke scope. List the test runner's config and setup files.
   */
  wiring: string[];
  /** The smoke scope: a few small files the `mutate` globs take. Without any, no smoke run. */
  smoke: string[];
  /**
   * Whether a changed or deleted test file stands for the source it covers, mutated whole
   * (scope.ts). So a PR that only weakens or drops a test is still tested against that code.
   */
  testSubjects: boolean;
  /** Whether a file whose change is formatting alone, by the app's Prettier, is left out. */
  formatCheck: boolean;
  /**
   * A score each mutated file must reach, on the lines mutated. Null leaves `thresholds.break`
   * alone. Needs Stryker's `json` reporter.
   */
  perFileThreshold: number | null;
  /** NODE_OPTIONS for Stryker's runs. */
  nodeOptions: string;
  /** The command that installs the app. */
  install: string;
  /** Space-separated Playwright browsers, installed and cached by playwright-install after `install`. */
  browsers: string;
  /**
   * The incremental results' cache. Keys are `<prefix>-pr-<n>-…` and `<prefix>-main-…`. With
   * `restoreMain`, a PR's first run starts from main's baseline. A change to a `restartOn` file
   * (one Stryker can't see) starts the PR over.
   */
  cache: { prefix: string; restoreMain: boolean; restartOn: string[] };
  /** When a push to main's incremental run is cut off. It then passes only if it saved results. */
  push: { timeoutMinutes: number };
  /**
   * Monthly sweep shards and each job's limit. `ignoreStatic` overrides Stryker's for shards alone
   * (null keeps it): PRs can skip static mutants (each reruns the suite). False makes the sweep
   * score them apart (sweep.ts).
   */
  sweep: { shards: number; timeoutMinutes: number; ignoreStatic: boolean | null };
};

export function defaults(): Settings {
  return {
    strykerConfig: 'stryker.config.json',
    wiring: ['package.json', 'package-lock.json', 'patches/**', '.github/workflows/mutation.yml'],
    smoke: [],
    testSubjects: true,
    formatCheck: true,
    perFileThreshold: null,
    nodeOptions: '',
    install: 'npm ci',
    browsers: '',
    cache: { prefix: 'stryker-incremental', restoreMain: true, restartOn: [] },
    push: { timeoutMinutes: 170 },
    sweep: { shards: 8, timeoutMinutes: 180, ignoreStatic: null },
  };
}

const isStrings = (value: unknown) => Array.isArray(value) && value.every((v) => typeof v === 'string');
const isPositive = (value: unknown) => Number.isInteger(value) && Number(value) > 0;

/**
 * Checks one section's keys against the defaults' types, returning the merged
 * section. Throws naming the key on anything unknown or mistyped.
 */
function merge<T extends Record<string, unknown>>(given: Record<string, unknown>, base: T, where: string): T {
  const out: Record<string, unknown> = { ...base };
  for (const [key, value] of Object.entries(given)) {
    const name = `${where}${key}`;
    if (!(key in base)) throw new Error(`mutation: unknown setting "${name}"`);
    const fallback = base[key];
    if (key === 'perFileThreshold') {
      if (value !== null && !(typeof value === 'number' && value >= 0 && value <= 100)) {
        throw new Error(`mutation: "${name}" must be a score from 0 to 100, or null`);
      }
    } else if (key === 'ignoreStatic') {
      if (value !== null && typeof value !== 'boolean') {
        throw new Error(`mutation: "${name}" must be a boolean, or null`);
      }
    } else if (Array.isArray(fallback)) {
      if (!isStrings(value)) throw new Error(`mutation: "${name}" must be a list of strings`);
    } else if (typeof fallback === 'number') {
      if (!isPositive(value)) throw new Error(`mutation: "${name}" must be a positive integer`);
    } else if (isRecord(fallback)) {
      if (!isRecord(value)) throw new Error(`mutation: "${name}" must be an object`);
      out[key] = merge(value, fallback, `${name}.`);
      continue;
    } else if (typeof value !== typeof fallback) {
      throw new Error(`mutation: "${name}" must be a ${typeof fallback}`);
    }
    out[key] = value;
  }
  return out as T;
}

/**
 * The app's settings: its `mutation` section over the defaults.
 */
export function parseSettings(section: Record<string, unknown>): Settings {
  return merge(section, defaults(), '');
}

/**
 * The app's settings, read from its checkout.
 */
export function readSettings(root: string = appRoot()): Settings {
  return parseSettings(appConfig('mutation', root));
}

/**
 * The files Stryker's setup rests on: the settings' list, plus the Stryker
 * config and `.github/ci.json`, which always count.
 */
export function wiringGlobs(settings: Settings) {
  return [settings.strykerConfig, '.github/ci.json', ...settings.wiring];
}

export type StrykerConfig = {
  mutate: string[];
  thresholds: Record<string, unknown>;
  reporters: string[];
  raw: Record<string, unknown>;
};

/**
 * A Stryker config's text, checked for what the scripts read: a `mutate` list of globs, plus any
 * thresholds and reporters.
 */
export function parseStrykerConfig(text: string | null, name = 'stryker.config.json'): StrykerConfig {
  if (text === null) throw new Error(`${name} not found`);
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    throw new Error(`${name} is not JSON`);
  }
  if (!isRecord(raw)) throw new Error(`${name} must hold an object`);
  if (!isStrings(raw.mutate)) throw new Error(`${name} has no mutate list`);
  const thresholds = isRecord(raw.thresholds) ? raw.thresholds : {};
  const reporters = isStrings(raw.reporters) ? raw.reporters : [];
  return {
    mutate: raw.mutate as string[],
    thresholds,
    reporters: reporters as string[],
    raw,
  };
}

/**
 * The app's Stryker config.
 */
export function readStrykerConfig(settings: Settings, root: string = appRoot()) {
  return parseStrykerConfig(readText(path.join(root, settings.strykerConfig)), settings.strykerConfig);
}

/**
 * Stryker's `thresholds.break`, or null when it has none.
 */
export function breakThreshold(config: StrykerConfig) {
  const value = config.thresholds.break;
  return typeof value === 'number' ? value : null;
}

/**
 * Writes the settings the composite actions' steps read as outputs.
 */
export function main(root: string = appRoot()) {
  const settings = readSettings(root);
  setOutput('stryker-config', settings.strykerConfig);
  setOutput('node-options', settings.nodeOptions);
  setOutput('install', settings.install);
  setOutput('browsers', settings.browsers);
  setOutput('per-file-threshold', String(settings.perFileThreshold ?? ''));
  setOutput('cache-prefix', settings.cache.prefix);
  setOutput('restore-main', String(settings.cache.restoreMain));
  setOutput('push-timeout-minutes', String(settings.push.timeoutMinutes));
  setOutput('sweep-shards', String(settings.sweep.shards));
  setOutput('sweep-timeout-minutes', String(settings.sweep.timeoutMinutes));
  return 0;
}

if (isMain(import.meta.url)) process.exitCode = main();
