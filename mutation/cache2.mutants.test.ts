import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { stepOutputs } from '../lib/test-script.ts';
import { filesHash, main } from './cache2.ts';

function dir(files: Record<string, string>) {
  const root = mkdtempSync(path.join(tmpdir(), 'cache-m-'));
  for (const [name, text] of Object.entries(files)) {
    mkdirSync(path.dirname(path.join(root, name)), { recursive: true });
    writeFileSync(path.join(root, name), text);
  }
  return root;
}

afterEach(() => {
  delete process.env.GITHUB_OUTPUT;
  vi.restoreAllMocks();
});

describe('filesHash order', () => {
  it('hashes files in path order whatever order the globs name them', () => {
    const root = dir({ 'a.txt': '1', 'b.txt': '2' });
    expect(filesHash(['b.txt', 'a.txt'], root)).toBe(filesHash(['a.txt', 'b.txt'], root));
  });
});

describe('main arguments', () => {
  it('refuses a word other than pr or main, even with a number', () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    expect(main(['push', '5'], dir({}), {})).toBe(2);
    expect(main(['', '5'], dir({}), {})).toBe(2);
  });

  it('takes main with no number, and ignores restartOn for it', () => {
    const out = stepOutputs();
    process.env.GITHUB_OUTPUT = out.file;
    const root = dir({
      '.github/ci.json': JSON.stringify({ mutation: { cache: { restartOn: ['lock'] } } }),
      lock: 'x',
    });
    expect(main(['main'], root, { GITHUB_RUN_ID: '3', GITHUB_RUN_ATTEMPT: '4' })).toBe(0);
    expect(out.read()).toEqual({
      key: 'stryker-incremental-main-3-4',
      'restore-keys': 'stryker-incremental-main-',
    });
  });
});
