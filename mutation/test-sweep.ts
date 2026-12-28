// What the unit and integration tests of sweep share.

import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { vi } from 'vitest';
import { stepOutputs } from '../lib/test-script.ts';

// Stryker's reason for a static mutant it skipped under ignoreStatic.
export const STATIC = 'Static mutant (and "ignoreStatic" was enabled)';

export const at = (line: number, column = 1) => ({ start: { line, column } });

export const mutant = (id: string, status: string, extra: Record<string, unknown> = {}) => ({
  id,
  status,
  mutatorName: 'X',
  location: at(1),
  ...extra,
});

export const config = {
  mutate: ['src/**/*.ts', '!**/*.d.ts'],
  thresholds: { high: 80, low: 60, break: 68 },
};

/** The sources of an app to sweep: a.ts has 3 lines, b.ts 1 and c.ts 2. */
export const SOURCES = {
  'src/a.ts': 'a\nb\nc',
  'src/b.ts': 'a',
  'src/c.ts': 'a\nb',
  'src/x.d.ts': 'x',
  'README.md': 'r',
};

/**
 * An app to sweep, with what a run writes for Actions and prints kept apart from this run's own.
 * `make` puts its files in a folder: a repository for planning, which asks git for the files.
 */
export function sweepApp(
  make: (files: Record<string, string>) => string,
  {
    mutation = {},
    stryker = config,
    sources = SOURCES,
  }: { mutation?: Record<string, unknown>; stryker?: Record<string, unknown>; sources?: Record<string, string> },
) {
  const out = stepOutputs();
  const summaryFile = path.join(mkdtempSync(path.join(tmpdir(), 'sweep-out-')), 'summary');
  vi.stubEnv('GITHUB_OUTPUT', out.file);
  vi.stubEnv('GITHUB_STEP_SUMMARY', summaryFile);
  vi.spyOn(console, 'log').mockImplementation(() => {});
  vi.spyOn(console, 'error').mockImplementation(() => {});
  const root = make({
    '.github/ci.json': JSON.stringify({ mutation: { sweep: { shards: 2 }, ...mutation } }),
    'stryker.config.json': JSON.stringify(stryker),
    ...sources,
  });
  return { root, out, summaryFile };
}
