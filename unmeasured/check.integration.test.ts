import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { testApp, writeFiles } from '../review/testApp.ts';
import { trackedFiles } from './check.ts';

describe('trackedFiles', () => {
  it('says to run from the checkout when git fails', () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'not-git-'));
    expect(() => trackedFiles(path.join(dir, 'missing'))).toThrow(
      /git ls-files failed .*run this step from the app's checkout/,
    );
  });

  it('lists what git tracks, odd names included', () => {
    const root = testApp({ 'src/a b.ts': '', 'src/"q".ts': '' });
    writeFiles(root, { 'untracked.ts': '' });
    expect(trackedFiles(root).sort()).toEqual(['package.json', 'src/"q".ts', 'src/a b.ts']);
  });
});
