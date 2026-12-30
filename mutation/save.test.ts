import { mkdtempSync, utimesSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { RESULTS } from './caught.ts';
import { main } from './save.ts';
import { importOnly, runAsScript, stepOutputs } from '../lib/test-script.ts';
import { SOURCE, mutant } from './test-caught.ts';
import { writeFiles } from './test-repo.ts';

const CONFIG = 'reports/stryker-pr.config.json';
const REPORT = JSON.stringify({
  files: { 'src/App.tsx': { source: SOURCE, mutants: [mutant('a', 1), mutant('b', 2)] } },
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

/** An app whose results hold `text`, written `after` seconds after the config. */
function app(text: string | null, after: number) {
  const root = mkdtempSync(path.join(tmpdir(), 'save-'));
  writeFiles(root, { [CONFIG]: '{}', ...(text === null ? {} : { [RESULTS]: text }) });
  utimesSync(path.join(root, CONFIG), 100, 100);
  if (text !== null) utimesSync(path.join(root, RESULTS), 100 + after, 100 + after);
  return root;
}

/** What the step says of them. */
function look(text: string | null, after: number) {
  const outputs = stepOutputs();
  vi.stubEnv('GITHUB_OUTPUT', outputs.file);
  const log = vi.spyOn(console, 'log').mockReturnValue();
  expect(main([CONFIG], app(text, after))).toBe(0);
  return [outputs.read().exist, log.mock.lastCall?.[0] as unknown];
}

describe('the results a run leaves', () => {
  it('are saved when Stryker wrote them', () => {
    expect(look(REPORT, 1)).toEqual(['true', 'Saving 2 mutant results for the next run.']);
  });

  it.each([
    ['restored, as it stopped before testing', REPORT, -1],
    ['as old as the config', REPORT, 0],
    ['cut off while being written', REPORT.slice(0, -20), 1],
    ['missing', null, 0],
  ])('are not saved when %s', (_, text, after) => {
    expect(look(text, after)).toEqual(['false', 'This run left no results to save.']);
  });

  it('are looked for by the command line only', async () => {
    const { file, read } = stepOutputs();
    vi.spyOn(console, 'log').mockReturnValue();
    await importOnly('mutation/save.ts');
    expect(read()).toEqual({});
    // Compared with any other file than the config, these would be saved.
    const root = app(REPORT, -1);
    expect(await runAsScript('mutation/save.ts', [CONFIG], { APP_ROOT: root, GITHUB_OUTPUT: file })).toBe(0);
    expect(read()).toEqual({ exist: 'false' });
  });
});
