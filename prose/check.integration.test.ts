import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { repoFindings } from './check.ts';
import { trackedFiles } from './files.ts';

const LONG = `${Array.from({ length: 21 }, () => 'word').join(' ')}.`;

/** A throwaway checkout tracking these files. */
function app(files: Record<string, string>) {
  const root = mkdtempSync(path.join(tmpdir(), 'prose-'));
  for (const [file, text] of Object.entries(files)) {
    mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
    writeFileSync(path.join(root, file), text);
  }
  const git = (...args: string[]) => execFileSync('git', ['-C', root, ...args], { stdio: 'ignore' });
  git('init', '-q');
  git('add', '.');
  return root;
}

describe('the repo check', () => {
  it('skips a tracked file that is gone, and needs no TypeScript without a src', () => {
    const root = app({ 'a b.md': 'Fine.', 'gone.md': LONG });
    rmSync(path.join(root, 'gone.md'));
    expect(trackedFiles(root)).toEqual(['a b.md']);
    expect(repoFindings(root)).toEqual([]);
  });
});
