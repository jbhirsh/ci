// Reads review and autofix settings and files from the base: PR code could rewrite instructions.
// Autofix (on `workflow_run`) reads the default branch. With no ref it reads the working tree.

import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { appConfig } from '../lib/app.ts';

/**
 * A file as `ref` holds it, else the working tree's; null when absent.
 *
 * @param file repo-relative path
 * @param where
 */
export function readAppFile(file: string, { root, ref }: { root: string; ref?: string }): string | null {
  try {
    if (!ref) return readFileSync(path.join(root, file), 'utf8');
    return execFileSync('git', ['-C', root, 'show', `${ref}:${file}`], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    });
  } catch {
    return null;
  }
}

/**
 * The app's settings for one tool (its key in `.github/ci.json`), read as
 * `ref` holds them.
 */
export function loadConfig(tool: string, { root, ref }: { root: string; ref?: string }): Record<string, unknown> {
  if (!ref) return appConfig(tool, root);
  const text = readAppFile('.github/ci.json', { root, ref });
  if (text === null) return {};
  // appConfig reads a checkout; give it one holding just that file.
  const copy = mkdtempSync(path.join(tmpdir(), 'ci-config-'));
  mkdirSync(path.join(copy, '.github'));
  writeFileSync(path.join(copy, '.github', 'ci.json'), text);
  return appConfig(tool, copy);
}

/**
 * Throws on an unread key, so a typo in `.github/ci.json` fails the self-test.
 */
export function onlyKnownKeys(tool: string, section: Record<string, unknown>, known: string[]) {
  for (const key of Object.keys(section)) {
    if (!known.includes(key)) {
      throw new Error(`.github/ci.json: "${tool}.${key}" is not a setting (${known.join(', ')})`);
    }
  }
}

/**
 * A setting that must be a list of non-empty strings, or the default.
 *
 * @param name e.g. `review.skip`
 * @param value
 * @param fallback
 */
export function stringList(name: string, value: unknown, fallback: string[]): string[] {
  if (value === undefined) return fallback;
  if (!Array.isArray(value) || !value.every((v) => typeof v === 'string' && v.trim() !== '')) {
    throw new Error(`.github/ci.json: "${name}" must be a list of non-empty strings`);
  }
  return value as string[];
}

/**
 * A tool's `engine` setting (review, autofix): only "sdk" remains (jbhirsh/ci#68). Apps still set
 * it, so it is accepted and ignored until none does.
 *
 * @param name e.g. `review.engine`
 * @param value
 */
export function checkEngine(name: string, value: unknown) {
  if (value === undefined || value === 'sdk') return;
  throw new Error(`.github/ci.json: "${name}" must be "sdk", the only engine, or be left out`);
}

/**
 * A tool's `advisor` setting: a model name, or null for none.
 *
 * @param name e.g. `review.advisor`
 * @param value
 */
export function advisorSetting(name: string, value: unknown): string | null {
  if (value === undefined || value === null) return null;
  if (typeof value === 'string' && /^[a-z0-9][a-z0-9.-]*$/.test(value)) return value;
  throw new Error(`.github/ci.json: "${name}" must be a model name, such as "opus", or null`);
}
