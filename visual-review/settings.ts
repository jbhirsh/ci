// Visual review's settings, `visual-review` in the app's .github/ci.json (ci#64). An app without
// the key doesn't use it; enable.ts's gate and the self-test behave as before.

import { matchesAny } from '../lib/match.ts';
import { parseColumns } from '../lib/baselines.ts';
import type { Column } from '../lib/baselines.ts';

export type Settings = {
  // the screenshot workflow file; its main runs are the reference
  workflow: string;
  // its shot job, telling "no shots" from failure
  job: string;
  // shot folder globs relative to the checkout, paths kept
  folders: string[];
  // differing-pixel share before "changed" (default 0), for motion
  ratio: number;
  // share below which a change is minor, zoomed in a fold (default 0.001)
  minor: number;
  // row pairing (lib/baselines.ts's parseColumns); none: a row per shot
  columns: Column[];
  // what mockup patches may change, never lockfiles (visual-shots/mockup/action.yml)
  mockupPaths: string[];
};

/** Files a mockup patch never changes, whatever `mockupPaths` says. */
const LOCKFILES = ['**/package-lock.json', '**/npm-shrinkwrap.json', '**/yarn.lock', '**/pnpm-lock.yaml', '**/*.lock'];

/**
 * A list of globs inside the checkout, checked.
 */
function globs(value: unknown, name: string) {
  if (
    !Array.isArray(value) ||
    value.length === 0 ||
    !value.every((g) => typeof g === 'string' && g !== '' && !g.startsWith('/') && !g.split('/').includes('..'))
  ) {
    throw new Error(`.github/ci.json: visual-review.${name} must list globs inside the checkout`);
  }
  return (value as string[]).map((g) => g.replace(/(?<!\/)\/+$/, ''));
}

/**
 * The settings, checked; null when the app has no `visual-review` key.
 */
export function settings(config: Record<string, unknown>): Settings | null {
  if (Object.keys(config).length === 0) return null;
  const known = ['workflow', 'job', 'folders', 'ratio', 'minor', 'columns', 'mockupPaths'];
  const unknown = Object.keys(config).filter((k) => !known.includes(k));
  if (unknown.length > 0) {
    throw new Error(`.github/ci.json: visual-review has an unknown key: ${unknown.join(', ')}`);
  }
  const { workflow, job, ratio = 0, minor = 0.001 } = config;
  if (typeof workflow !== 'string' || !/^[\w.-]+\.ya?ml$/.test(workflow)) {
    throw new Error(".github/ci.json: visual-review.workflow is the screenshot workflow's file name (e2e.yml)");
  }
  if (typeof job !== 'string' || job.trim() === '' || /[\n\r]/.test(job)) {
    throw new Error(".github/ci.json: visual-review.job is the screenshot job's name");
  }
  if (typeof ratio !== 'number' || !(ratio >= 0 && ratio < 1)) {
    throw new Error('.github/ci.json: visual-review.ratio must be a share from 0 up to 1');
  }
  if (typeof minor !== 'number' || !(minor >= 0 && minor <= 1)) {
    throw new Error('.github/ci.json: visual-review.minor must be a share from 0 up to 1');
  }
  return {
    workflow,
    job,
    folders: globs(config.folders, 'folders'),
    ratio,
    minor,
    columns: parseColumns(config.columns, 'visual-review.columns') ?? [],
    mockupPaths: config.mockupPaths === undefined ? [] : globs(config.mockupPaths, 'mockupPaths'),
  };
}

/**
 * Whether a mockup patch may change this path.
 *
 * @param file a repository path
 * @param s
 */
export function mockupMayChange(file: string, s: Settings) {
  return matchesAny(file, s.mockupPaths) && !matchesAny(file, LOCKFILES);
}
