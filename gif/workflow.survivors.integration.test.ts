import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { main, readManifest } from './workflow.ts';

const SHA = 'a'.repeat(40);

describe('the record step', () => {
  const saved = { APP_ROOT: process.env.APP_ROOT };
  afterEach(() => {
    if (saved.APP_ROOT === undefined) delete process.env.APP_ROOT;
    else process.env.APP_ROOT = saved.APP_ROOT;
    vi.restoreAllMocks();
  });
  const app = () => {
    const root = mkdtempSync(path.join(tmpdir(), 'pr-gif-survivors-'));
    mkdirSync(path.join(root, '.github'));
    writeFileSync(path.join(root, '.github', 'ci.json'), JSON.stringify({ gif: {} }));
    process.env.APP_ROOT = root;
    return root;
  };
  const manifestOf = (root: string) => readManifest(readFileSync(path.join(root, 'pr-gif', 'pr-gif.json')));

  it('runs cli.ts for each scenario, and fails the step when it fails', async () => {
    const root = app();
    const env = {
      PR: '7',
      SCENARIOS: 'missing.ts',
      HEAD_SHA: SHA,
      PATH: process.env.PATH,
      NODE_COMPILE_CACHE: process.env.NODE_COMPILE_CACHE,
    };
    vi.spyOn(console, 'log').mockImplementation(() => {});
    expect(await main(['record'], { env, log: () => {} })).toBe(1);
    expect(manifestOf(root)).toMatchObject({ recorded: [], failed: ['missing'] });
  });
});
