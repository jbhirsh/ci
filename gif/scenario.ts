// Loads an app's scenarios and setup module for cli.ts and selftest.ts. Uses
// the app's Vite (runnerImport), so its import rules work, else Node's import.

import { existsSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { importFromApp } from '../lib/app.ts';

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/**
 * Imports `file` (from the app's root, or absolute) through the app's Vite,
 * or Node's import when the app has none.
 */
export async function loadModule(file: string, root: string): Promise<Record<string, unknown>> {
  const absolute = path.resolve(root, file);
  if (!existsSync(absolute)) throw new Error(`pr-gif: no such file: ${file}`);
  let vite: unknown;
  try {
    vite = await importFromApp('vite', root);
  } catch {
    vite = null;
  }
  if (isObject(vite) && typeof vite.runnerImport === 'function') {
    const runnerImport = vite.runnerImport as (id: string, config: object) => Promise<{ module: unknown }>;
    const { module } = await runnerImport(absolute, { root, logLevel: 'error' });
    return isObject(module) ? module : {};
  }
  const module: unknown = await import(pathToFileURL(absolute).href);
  return isObject(module) ? module : {};
}

/** The exit code of a run given a helper module (no default export), which the record step passes over. */
export const HELPER_EXIT = 3;

const SCENARIO_KEYS = ['name', 'path', 'viewport', 'colorScheme', 'clip', 'width', 'setup', 'ready', 'play'];

const isSize = (value: unknown): value is { width: number; height: number } =>
  isObject(value) &&
  typeof value.width === 'number' &&
  value.width > 0 &&
  typeof value.height === 'number' &&
  value.height > 0;

const isPoint = (value: Record<string, unknown>) => typeof value.x === 'number' && typeof value.y === 'number';

/**
 * What's wrong with a scenario module's default export, or nothing.
 */
export function scenarioProblems(scenario: unknown): string[] {
  if (!isObject(scenario)) return ['its default export is not a scenario object'];
  const problems = [];
  for (const key of Object.keys(scenario)) {
    if (!SCENARIO_KEYS.includes(key)) problems.push(`unknown key "${key}"`);
  }
  if (typeof scenario.play !== 'function') problems.push('play(page, gif) is missing');
  for (const hook of ['setup', 'ready']) {
    if (scenario[hook] !== undefined && typeof scenario[hook] !== 'function') {
      problems.push(`${hook} must be a function`);
    }
  }
  return [...problems, ...valueProblems(scenario)];
}

/** What's wrong with a scenario's settings, each of which may be left out. */
function valueProblems({ name, path: at, viewport, colorScheme, clip, width }: Record<string, unknown>): string[] {
  const checks: [boolean, string][] = [
    [name === undefined || (typeof name === 'string' && /^[\w.-]+$/.test(name)), 'name must be letters, digits, . _ -'],
    [at === undefined || (typeof at === 'string' && at.startsWith('/')), "path must start with '/'"],
    [viewport === undefined || isSize(viewport), 'viewport must be { width, height }'],
    [
      colorScheme === undefined || colorScheme === 'light' || colorScheme === 'dark',
      "colorScheme must be 'light' or 'dark'",
    ],
    [
      clip === undefined || typeof clip === 'function' || (isSize(clip) && isPoint(clip)),
      'clip must be { x, y, width, height } or a function of the page',
    ],
    [width === undefined || (typeof width === 'number' && width > 0), 'width must be a number above 0'],
  ];
  return checks.filter(([fine]) => !fine).map(([, problem]) => problem);
}

const SETUP_KEYS = ['options', 'beforeSetup', 'afterSetup', 'check'];

/** What's wrong with a setup module's `options`, which may be left out. */
function optionProblems(options: unknown): string[] {
  if (options === undefined) return [];
  if (!isObject(options)) return ['options must map names to { type }'];
  return Object.entries(options)
    .filter(([, option]) => !isObject(option) || (option.type !== 'boolean' && option.type !== 'string'))
    .map(([name]) => `option --${name} needs a type, 'boolean' or 'string'`);
}

/**
 * What's wrong with a setup module's default export, or nothing.
 */
export function setupProblems(setup: unknown): string[] {
  if (!isObject(setup)) return ['its default export is not a setup object'];
  const problems = [];
  for (const key of Object.keys(setup)) {
    if (!SETUP_KEYS.includes(key)) problems.push(`unknown key "${key}"`);
  }
  for (const hook of ['beforeSetup', 'afterSetup', 'check']) {
    if (setup[hook] !== undefined && typeof setup[hook] !== 'function') {
      problems.push(`${hook} must be a function`);
    }
  }
  return [...problems, ...optionProblems(setup.options)];
}

/**
 * Whether a file name is a scenario. Web: a .ts, .mjs or .js, not a test or
 * declaration. "ci-videos": only .yaml, as sift's scripts/take-gifs.sh takes
 * those. scenarioFiles and changedScenarios both ask this.
 */
export function isScenarioFile(name: string, source: 'web' | 'ci-videos' = 'web') {
  if (source === 'ci-videos') return /^[^/]+\.yaml$/.test(name);
  return /^[^/]+\.(ts|mjs|js)$/.test(name) && !/\.(test|d)\.(ts|mjs|js)$/.test(name);
}

/** The scenario files in `dir` (isScenarioFile). selftest.ts leaves out helpers once loaded. */
export function scenarioFiles(dir: string, root: string, source: 'web' | 'ci-videos' = 'web') {
  return readdirSync(path.join(root, dir))
    .filter((file) => isScenarioFile(file, source))
    .sort()
    .map((file) => path.join(dir, file));
}
