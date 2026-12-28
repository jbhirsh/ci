import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { filesToRead, globMatches, unreadFiles } from './coverage.ts';

// Paths and globs come from a model's tool calls, a PR's file list and an
// app's settings: anything at all.
const path = fc.stringMatching(/^[A-Za-z0-9_.-]{1,8}(\/[A-Za-z0-9_.-]{1,8}){0,3}$/);

describe('globMatches', () => {
  it('never throws, and a glob with no wildcard matches only itself', async () => {
    await fc.assert(
      fc.property(fc.string(), (glob) => {
        const matched = globMatches(glob, glob);
        if (!/[*?]/.test(glob)) {
          expect(matched).toBe(true);
          expect(globMatches(glob, `${glob}x`)).toBe(false);
        }
      }),
    );
  });

  it('`dir/**` matches every path under the folder', async () => {
    await fc.assert(
      fc.property(path, path, (dir, rest) => {
        expect(globMatches(`${dir}/**`, `${dir}/${rest}`)).toBe(true);
      }),
    );
  });
});

describe('filesToRead and unreadFiles', () => {
  it('keep a subset of the changed files, in order, and never a lockfile', async () => {
    await fc.assert(
      fc.property(fc.array(fc.oneof(path, fc.constant('package-lock.json'))), (files) => {
        const kept = filesToRead(files);
        expect(kept.every((f) => files.includes(f) && f !== 'package-lock.json')).toBe(true);
        expect(kept).toEqual(files.filter((f) => kept.includes(f)));
      }),
    );
  });

  it('a whole PR diff reads every file; no calls read none', async () => {
    await fc.assert(
      fc.property(fc.uniqueArray(path), (files) => {
        const all = [{ name: 'mcp__review__diff', input: {}, result: '' }];
        expect(unreadFiles(files, all, { repoDir: '/r' })).toEqual([]);
        expect(unreadFiles(files, [], { repoDir: '/r' })).toEqual(filesToRead(files));
      }),
    );
  });

  it('a listing of the PR covers exactly the deleted files, never a kept one', async () => {
    await fc.assert(
      fc.property(
        fc.uniqueArray(path).chain((files) => fc.tuple(fc.constant(files), fc.subarray(files))),
        ([files, removed]) => {
          // The stat's whole output, as git prints it.
          const stat = files.map((f) => ` ${f} | 3 ---`).join('\n');
          for (const call of [
            { name: 'mcp__review__diff_list', input: {}, result: '' },
            { name: 'mcp__review__diff_stat', input: {}, result: stat },
          ]) {
            const unread = unreadFiles(files, [call], { repoDir: '/r', removed });
            expect(unread).toEqual(filesToRead(files).filter((f) => !removed.includes(f)));
          }
        },
      ),
    );
  });

  it('a stat covers a deleted file only where its output shows the whole path', async () => {
    await fc.assert(
      fc.property(fc.uniqueArray(path, { minLength: 1 }), path, (files, other) => {
        fc.pre(!files.includes(other) && !files.includes(`.../${other}`));
        // A stat line for a path that isn't any of them: `.../x` or another file.
        const result = ` .../${other} | 3 ---\n ${other} | 3 ---`;
        const calls = [{ name: 'mcp__review__diff_stat', input: {}, result }];
        const unread = unreadFiles(files, calls, { repoDir: '/r', removed: files });
        expect(unread).toEqual(filesToRead(files));
      }),
    );
  });
});
