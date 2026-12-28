import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { matchesGlob, patchPaths, refusedPaths } from './patch.ts';
import { titled } from './publish.ts';

const segment = fc.stringMatching(/^[A-Za-z0-9_.-]{1,8}$/).filter((s) => s !== '..');
const filePath = fc.array(segment, { minLength: 1, maxLength: 4 }).map((s) => s.join('/'));

describe('publish helpers, for any input', () => {
  it('never throw, and refuse every .github/ path whatever is allowed', async () => {
    await fc.assert(
      fc.property(fc.string(), fc.array(fc.string()), filePath, (patch, allowed, p) => {
        patchPaths(patch);
        titled(patch, 'f');
        allowed.forEach((g) => matchesGlob(g, p));
        expect(refusedPaths([`.github/${p}`], allowed)).toEqual([`.github/${p}`]);
      }),
    );
  });
  it('allow a path by its own name, and ** allows any path not always refused', async () => {
    await fc.assert(
      fc.property(filePath, (p) => {
        const always =
          p.startsWith('.github/') ||
          /(^|\/)(package\.json|package-lock\.json|npm-shrinkwrap\.json|\.npmrc)$|(^|\/)node_modules\//.test(p);
        expect(refusedPaths([p], [p])).toEqual(always ? [p] : []);
        expect(refusedPaths([p], ['**'])).toEqual(always ? [p] : []);
      }),
    );
  });
  it('read back every file a patch names', async () => {
    await fc.assert(
      fc.property(fc.array(filePath, { maxLength: 5 }), (paths) => {
        const patch = paths.map((p) => `diff --git a/${p} b/${p}\n+x\n`).join('');
        expect(new Set(patchPaths(patch))).toEqual(new Set(paths));
      }),
    );
  });
});
