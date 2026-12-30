// `sync/manifest.json`: files every app keeps in step (ci#109), validated here. The sync opens a PR
// per app with differing files. This says which, and refuses a manifest that could make a PR wrong.
// It reads nothing from an app; the types and checks below give the rules.

import { lstatSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { SETTINGS_FILE } from '../lib/app.ts';
import { must } from '../lib/must.ts';

export type Companion = { key: string[]; value: string };
export type Variant = { source: string; why: string };
export type Entry = {
  // Byte-equal to `source`. Variants are whole files here (`why` printed), never app-declared.
  // Companions: needed ci.json keys, set on add or on a rename of the workflow. Removing entries never deletes app files.
  /** where the app holds it */
  path: string;
  /** where this repo holds it */
  source: string;
  apps: string[];
  /** by app */
  variants: Record<string, Variant>;
  companions: Companion[];
};
export type Unsynced = { source: string; why: string };
/** A file the sync once held and now deletes from its apps. */
export type Retired = { path: string; apps: string[]; why: string };
// `unsynced` lists each caller and reusable workflow no file carries, with why. The coverage test
// fails one neither synced nor listed, so a new tool needs its caller plus one line.
export type Manifest = { files: Entry[]; unsynced: Unsynced[]; retired?: Retired[] };
export type Resolved = {
  path: string;
  source: string;
  why: string | undefined;
  companions: Companion[];
};

/**
 * The apps holding synced files: ci.yml's `Against` matrix, copied; a test holds them equal.
 */
export const APPS = ['BoardGames', 'fog-and-frontier', 'sift'];

const isApp = (app: unknown): app is string => APPS.includes(app as string);

/** This repo's checkout. */
export const CI_ROOT = fileURLToPath(new URL('..', import.meta.url));

const MANIFEST = 'sync/manifest.json';
/** Keys that would reach an object's prototype when a companion is set. */
const UNSAFE_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const isText = (value: unknown): value is string => typeof value === 'string' && value.trim() !== '';

/**
 * What is wrong with a manifest path, or null: relative, `/`, ordinary segments.
 */
export function pathProblem(value: unknown): string | null {
  if (typeof value !== 'string' || value === '') return 'must be a non-empty string';
  // No entry may point outside a checkout. A bidirectional override could make a path read as
  // another. Writes under `.git` are unreviewed.
  if (value.includes('\\')) return 'must be written with "/" only';
  if (/[\p{Cc}\p{Cf}]/u.test(value)) return 'must have no control or invisible formatting character';
  if (value.startsWith('/') || /^[A-Za-z]:/.test(value)) return 'must be relative';
  const segments = value.split('/');
  if (segments.some((segment) => ['', '.', '..'].includes(segment))) {
    return 'must have no empty, "." or ".." segment';
  }
  if (must(segments[0]).toLowerCase() === '.git') return 'must not be under .git';
  return null;
}

/**
 * Refuses keys not in `known`, so a typo (`variant`) isn't ignored.
 */
function unknownKeys(value: Record<string, unknown>, known: string[], at: string, problems: string[]) {
  for (const key of Object.keys(value)) {
    if (!known.includes(key)) problems.push(`${at}: unknown key "${key}"`);
  }
}

/**
 * @returns whether it is a valid path
 */
function checkPath(value: unknown, at: string, problems: string[]): boolean {
  const problem = pathProblem(value);
  if (problem) problems.push(`${at} ${problem}`);
  return problem === null;
}

/**
 * @param value
 * @param at
 * @param apps this file's apps, as far as they were valid
 * @param source this file's canonical source
 * @param problems
 */
function checkVariants(value: unknown, at: string, apps: string[], source: string | undefined, problems: string[]) {
  if (!isObject(value)) return void problems.push(`${at} must be an object of app → variant`);
  for (const [app, variant] of Object.entries(value)) {
    const where = `${at}.${app}`;
    if (!apps.includes(app)) problems.push(`${where}: "${app}" is not one of this file's apps`);
    if (!isObject(variant)) {
      problems.push(`${where} must be an object with a source and a why`);
      continue;
    }
    unknownKeys(variant, ['source', 'why'], where, problems);
    if (checkPath(variant.source, `${where}.source`, problems) && variant.source === source) {
      problems.push(`${where}.source is the canonical source: a variant must differ`);
    }
    if (!isText(variant.why)) problems.push(`${where}.why must say why the app differs`);
  }
}

function checkCompanions(value: unknown, at: string, problems: string[]) {
  if (!Array.isArray(value)) return void problems.push(`${at} must be an array`);
  const seen = new Set();
  value.forEach((companion, i) => {
    const where = `${at}[${i}]`;
    if (!isObject(companion)) return void problems.push(`${where} must be an object`);
    unknownKeys(companion, ['key', 'value'], where, problems);
    const { key } = companion;
    if (!Array.isArray(key) || key.length === 0 || !key.every(isText)) {
      problems.push(`${where}.key must be a non-empty array of key names`);
    } else {
      if (key.some((segment) => UNSAFE_KEYS.has(segment))) {
        problems.push(`${where}.key may not use ${[...UNSAFE_KEYS].join(', ')}`);
      }
      const id = JSON.stringify(key);
      if (seen.has(id)) problems.push(`${where}.key repeats an earlier companion`);
      seen.add(id);
    }
    if (!isText(companion.value)) problems.push(`${where}.value must be a non-empty string`);
  });
}

function checkEntry(entry: unknown, at: string, problems: string[]) {
  if (!isObject(entry)) return void problems.push(`${at} must be an object`);
  unknownKeys(entry, ['path', 'source', 'apps', 'variants', 'companions'], at, problems);
  // Companions are the one way the sync touches the app's settings. Paths need not be under
  // `.github/`: the sync PR meets the required checks.
  if (checkPath(entry.path, `${at}.path`, problems) && entry.path === SETTINGS_FILE) {
    problems.push(`${at}.path is ${SETTINGS_FILE}: the app's own settings are never synced`);
  }
  checkPath(entry.source, `${at}.source`, problems);
  // Only a variant's valid path is compared with it, so an invalid source can't be equalled.
  const source = typeof entry.source === 'string' ? entry.source : undefined;
  let apps: string[] = [];
  if (!Array.isArray(entry.apps) || entry.apps.length === 0) {
    problems.push(`${at}.apps must be a non-empty array`);
  } else {
    for (const app of entry.apps) {
      if (!isApp(app)) problems.push(`${at}.apps: "${String(app)}" is not an app`);
    }
    if (new Set(entry.apps).size !== entry.apps.length) problems.push(`${at}.apps repeats an app`);
    apps = entry.apps.filter(isApp);
  }
  if ('variants' in entry) checkVariants(entry.variants, `${at}.variants`, apps, source, problems);
  if ('companions' in entry) checkCompanions(entry.companions, `${at}.companions`, problems);
}

/**
 * @param value the `retired` list
 * @param synced the apps each lower-cased path of `files` goes to: none of them may retire it
 */
function checkRetired(value: unknown, synced: Map<string, unknown[]>, problems: string[]) {
  if (!Array.isArray(value)) return void problems.push('retired must be an array');
  const seen = new Set();
  value.forEach((entry, i) => {
    const at = `retired[${i}]`;
    if (!isObject(entry)) return void problems.push(`${at} must be an object`);
    unknownKeys(entry, ['path', 'apps', 'why'], at, problems);
    if (checkPath(entry.path, `${at}.path`, problems)) {
      const key = String(entry.path).toLowerCase();
      if (entry.path === SETTINGS_FILE) problems.push(`${at}.path is ${SETTINGS_FILE}: it is never deleted`);
      const apps = Array.isArray(entry.apps) ? entry.apps : [];
      if (synced.get(key)?.some((app) => apps.includes(app))) {
        problems.push(`${at}.path is still synced by a file above`);
      }
      if (seen.has(key)) problems.push(`${at}.path is listed twice`);
      seen.add(key);
    }
    if (!Array.isArray(entry.apps) || entry.apps.length === 0 || !entry.apps.every(isApp)) {
      problems.push(`${at}.apps must list apps`);
    }
    if (!isText(entry.why)) problems.push(`${at}.why must say why it is deleted`);
  });
}

/** What the `files` entries have held so far, and the problems found. */
type Seen = {
  paths: Map<string, string>;
  holders: Map<string, unknown[]>;
  carried: Set<string>;
  problems: string[];
};

/** Paths differing only by case are one file on some disks, and a file can't also be a folder. */
function pathProblems(given: string, apps: unknown, at: string, { paths, holders, problems }: Seen) {
  const key = given.toLowerCase();
  holders.set(key, Array.isArray(apps) ? apps : []);
  const first = paths.get(key);
  if (first) problems.push(`${at}.path "${given}" is already ${first} (case aside)`);
  else paths.set(key, `${at}.path`);
  for (const [other, where] of paths) {
    if (key.startsWith(`${other}/`)) problems.push(`${at}.path is inside ${where}, a file`);
    if (other.startsWith(`${key}/`)) problems.push(`${where} is inside ${at}.path, a file`);
  }
}

/** Checks one `files` entry, noting its path and the sources it carries. */
function fileProblems(entry: unknown, at: string, seen: Seen) {
  checkEntry(entry, at, seen.problems);
  if (!isObject(entry)) return;
  if (typeof entry.path === 'string') pathProblems(entry.path, entry.apps, at, seen);
  const variants = isObject(entry.variants) ? Object.values(entry.variants) : [];
  for (const source of [entry.source, ...variants.map((v) => (isObject(v) ? v.source : undefined))]) {
    if (typeof source === 'string') seen.carried.add(source);
  }
}

function unsyncedProblems(unsynced: unknown[], { carried, problems }: Seen) {
  const listed = new Set();
  unsynced.forEach((entry, i) => {
    const at = `unsynced[${i}]`;
    if (!isObject(entry)) return void problems.push(`${at} must be an object`);
    unknownKeys(entry, ['source', 'why'], at, problems);
    if (checkPath(entry.source, `${at}.source`, problems)) {
      if (listed.has(entry.source)) problems.push(`${at}.source is listed twice`);
      listed.add(entry.source);
      if (carried.has(String(entry.source))) {
        problems.push(`${at}.source is synced by a file above: it is not unsynced`);
      }
    }
    if (!isText(entry.why)) problems.push(`${at}.why must say why no app holds a copy`);
  });
}

/**
 * Everything wrong with a parsed manifest, for any value at all: an empty
 * list means it is one. Never throws.
 */
export function manifestProblems(value: unknown): string[] {
  if (!isObject(value)) return ['the manifest must be an object'];
  const problems: string[] = [];
  unknownKeys(value, ['files', 'unsynced', 'retired'], 'manifest', problems);
  const { files, unsynced } = value;
  if (!Array.isArray(files)) problems.push('files must be an array');
  if (!Array.isArray(unsynced)) problems.push('unsynced must be an array');
  const seen: Seen = { paths: new Map(), holders: new Map(), carried: new Set(), problems };
  if (Array.isArray(files)) files.forEach((entry, i) => fileProblems(entry, `files[${i}]`, seen));
  if (Array.isArray(unsynced)) unsyncedProblems(unsynced, seen);
  if ('retired' in value) checkRetired(value.retired, seen.holders, problems);
  return problems;
}

const manifestError = (problems: string[]): Error =>
  new Error(`${MANIFEST}:\n${problems.map((problem) => `  - ${problem}`).join('\n')}`);

/**
 * Parses and validates a manifest's text; optional parts get their empty value.
 */
export function parseManifest(text: string): Manifest {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch (error) {
    throw manifestError([`is not JSON: ${error instanceof Error ? error.message : String(error)}`]);
  }
  const problems = manifestProblems(value);
  if (problems.length > 0) throw manifestError(problems);
  const { files, unsynced, retired } = value as {
    files: (Omit<Entry, 'variants' | 'companions'> & Partial<Entry>)[];
    unsynced: Unsynced[];
    retired?: Retired[];
  };
  return {
    files: files.map((entry) => ({ variants: {}, companions: [], ...entry })),
    unsynced,
    ...(retired && { retired }),
  };
}

/**
 * What is at `file`, a link itself rather than what it points to, or null.
 */
export function lstatOrNull(file: string) {
  try {
    return lstatSync(file);
  } catch {
    return null;
  }
}

/**
 * Whether a regular file is at `file` (not a folder, not a link: a link could
 * point outside the checkout).
 */
const isFile = (file: string) => lstatOrNull(file)?.isFile() === true;

/**
 * Reads the manifest and checks its files: sources exist and variants differ from the canonical.
 *
 * @param root this repo's checkout
 */
export function loadManifest(root: string = CI_ROOT): Manifest {
  const manifest = parseManifest(readFileSync(path.join(root, MANIFEST), 'utf8'));
  const problems: string[] = [];
  const exists = (source: string, at: string) => {
    const found = isFile(path.join(root, source));
    if (!found) problems.push(`${at} "${source}" is not a file in jbhirsh/ci`);
    return found;
  };
  manifest.files.forEach((entry, i) => {
    const canonical = exists(entry.source, `files[${i}].source`);
    for (const [app, variant] of Object.entries(entry.variants)) {
      const at = `files[${i}].variants.${app}.source`;
      if (!exists(variant.source, at) || !canonical) continue;
      const same = readFileSync(path.join(root, variant.source)).equals(readFileSync(path.join(root, entry.source)));
      if (same) problems.push(`${at} "${variant.source}" is identical to the canonical`);
    }
  });
  manifest.unsynced.forEach((entry, i) => exists(entry.source, `unsynced[${i}].source`));
  if (problems.length > 0) throw manifestError(problems);
  return manifest;
}

/**
 * Each file an app holds: its path, content source (variant if any, with why) and companions.
 */
export function resolve(manifest: Manifest, app: string): Resolved[] {
  if (!APPS.includes(app)) throw new Error(`unknown app "${app}" (the apps: ${APPS.join(', ')})`);
  return manifest.files
    .filter((entry) => entry.apps.includes(app))
    .map((entry) => {
      const variant = entry.variants[app];
      return {
        path: entry.path,
        source: variant ? variant.source : entry.source,
        why: variant?.why,
        companions: entry.companions,
      };
    });
}

/**
 * Why a companion can't be set in ci.json, or null: folders on its way must be objects. The last
 * key may exist.
 *
 * @param settings the app's parsed ci.json
 * @param key
 */
export function companionProblem(settings: Record<string, unknown>, key: string[]): string | null {
  let at: unknown = settings;
  for (const [i, segment] of key.slice(0, -1).entries()) {
    if (!isObject(at) || !Object.hasOwn(at, segment)) return null;
    // Own entries only, so no key reaches a prototype.
    at = new Map(Object.entries(at)).get(segment);
    if (!isObject(at)) {
      return `${SETTINGS_FILE}: "${key.slice(0, i + 1).join('.')}" is not an object, so "${key.join('.')}" can't be set`;
    }
  }
  return null;
}
