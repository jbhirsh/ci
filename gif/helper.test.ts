import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { main as record } from './cli.ts';
import { HELPER_EXIT } from './scenario.ts';
import { main as step, readManifest } from './workflow.ts';

// A module in the scenarios folder with no default export is a helper the
// scenarios share (selftest.ts passes it over too): the recorder says so and
// exits with HELPER_EXIT, and the record step counts it as neither recorded
// nor failed, so a PR that only changes a helper doesn't fail PR GIFs.

/** An app with the given files, as APP_ROOT. */
function app(files: Record<string, string>) {
  const root = mkdtempSync(path.join(tmpdir(), 'gif-helper-'));
  for (const [file, text] of Object.entries({
    '.github/ci.json': JSON.stringify({ gif: {} }),
    'package.json': '{"type": "module"}',
    ...files,
  })) {
    mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
    writeFileSync(path.join(root, file), text);
  }
  process.env.APP_ROOT = root;
  return root;
}

afterEach(() => {
  delete process.env.APP_ROOT;
  process.exitCode = undefined;
  vi.restoreAllMocks();
});

describe('a helper module among the scenarios', () => {
  it('is passed over by the recorder with the helper exit code, building nothing', async () => {
    app({ 'helper.mjs': 'export const ready = () => {};' });
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    await record(['helper.mjs']);
    expect(process.exitCode).toBe(HELPER_EXIT);
    expect(log).toHaveBeenCalledWith('pr-gif: helper.mjs is a helper (no default export): nothing to record');
  });

  it('is neither recorded nor failed by the record step, which passes', async () => {
    const root = app({});
    const env = { PR: '7', SCENARIOS: 'helper.ts', AUTOMATIC: 'true', HEAD_SHA: 'e'.repeat(40) };
    expect(await step(['record'], { env, run: () => HELPER_EXIT, log: () => {} })).toBe(0);
    expect(readManifest(readFileSync(path.join(root, 'pr-gif', 'pr-gif.json')))).toMatchObject({
      recorded: [],
      failed: [],
    });
  });

  it('is told apart from a failure: the same step fails on any other exit code', async () => {
    const root = app({});
    const env = { PR: '7', SCENARIOS: 'a.ts', AUTOMATIC: 'true', HEAD_SHA: 'e'.repeat(40) };
    expect(await step(['record'], { env, run: () => 1, log: () => {} })).toBe(1);
    expect(readManifest(readFileSync(path.join(root, 'pr-gif', 'pr-gif.json')))).toMatchObject({ failed: ['a'] });
  });
});
