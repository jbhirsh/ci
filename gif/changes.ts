// Which of a PR's changed files are GIF scenarios.

import path from 'node:path';
import { scenarioName } from './options.ts';
import { isScenarioFile } from './scenario.ts';
import { must } from '../lib/must.ts';

/** A scenario's name as it goes into a marker and a folder. */
const NAME = /^\w[\w.-]*$/;

export const isName = (name: string) => NAME.test(name) && !name.includes('--');

/** One file a PR changes. */
export type Change = {
  /** its path, from the repository's root */
  file: string;
  removed: boolean;
};

/**
 * The files `git diff --name-status --no-renames -z` lists.
 */
export function parseNameStatus(text: string): Change[] {
  const fields = text.split('\0');
  const changes: Change[] = [];
  for (let i = 0; i + 1 < fields.length; i += 2) {
    if (!fields[i]) break;
    changes.push({ file: must(fields[i + 1]), removed: fields[i] === 'D' });
  }
  return changes;
}

/** Files from `gh api --paginate --jq` pulls/<n>/files lines; other content is ignored. */
export function parseApiFiles(text: string): Change[] {
  const changes: Change[] = [];
  for (const line of text.split('\n')) {
    let value: unknown;
    try {
      value = JSON.parse(line);
    } catch {
      continue;
    }
    const { filename, status } = (value ?? {}) as Record<string, unknown>;
    if (typeof filename === 'string' && typeof status === 'string') {
      changes.push({ file: filename, removed: status === 'removed' });
    }
  }
  return changes;
}

/**
 * The PR's added or changed scenarios directly in `gif.scenarios`, plainly named for arguments and markers,
 * sorted. Removed ones aren't recorded.
 */
export function changedScenarios(changes: readonly Change[], folder: string | undefined, source: 'web' | 'ci-videos') {
  if (!folder) return [];
  const dir = path.posix.normalize(folder).replace(/\/$/, '');
  const files = changes
    .filter(({ file, removed }) => {
      if (removed || path.posix.dirname(file) !== dir) return false;
      const name = path.posix.basename(file);
      return isScenarioFile(name, source) && isName(name);
    })
    .map(({ file }) => file);
  return [...new Set(files)].sort();
}

/** A changed scenario's GIF name from its file; a web scenario may rename itself. */
export const fileScenarioName = (file: string) => scenarioName(file, undefined);
