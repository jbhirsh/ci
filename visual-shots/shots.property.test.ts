import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { mockupMayChange, settings } from '../visual-review/settings.ts';
import { decodePatch, parseManifest, patchProblem } from './shots.ts';
import type { Settings } from '../visual-review/settings.ts';

const s = settings({
  workflow: 'v.yml',
  job: 'v',
  folders: ['f'],
  mockupPaths: ['src/**', 'public/**'],
}) as Settings;
const segment = fc.stringMatching(/^[A-Za-z0-9._-]{1,12}$/);
const repoPath = fc.array(segment, { minLength: 1, maxLength: 5 }).map((p) => p.join('/'));

describe('parseManifest, for any JSON', () => {
  it('either refuses it plainly or returns a checked manifest', async () => {
    await fc.assert(
      fc.property(fc.jsonValue(), (value) => {
        let m: ReturnType<typeof parseManifest>;
        try {
          m = parseManifest(value);
        } catch (error) {
          expect(String(error)).toMatch(/isn't one visual-shots wrote/);
          return;
        }
        expect(m.sha).toMatch(/^[0-9a-f]{40}$/);
        expect(m.base).toMatch(/^[0-9a-f]{40}$/);
      }),
    );
  });
});

describe('patchProblem, for any paths', () => {
  it('never lets through a path outside mockupPaths, or a lockfile', async () => {
    await fc.assert(
      fc.property(fc.array(repoPath, { minLength: 1, maxLength: 6 }), (files) => {
        const problem = patchProblem({ files, summary: '', s });
        expect(problem !== null || files.every((f) => mockupMayChange(f, s))).toBe(true);
        expect(problem !== null || !files.some((f) => f.endsWith('package-lock.json'))).toBe(true);
      }),
    );
  });
});

describe('decodePatch, for any text', () => {
  it('decodes or refuses with a message, never anything else', async () => {
    await fc.assert(
      fc.property(fc.string({ maxLength: 200 }), (text) => {
        try {
          expect(decodePatch(text)).toBeInstanceOf(Buffer);
        } catch (error) {
          expect(String(error)).toMatch(/mockup_patch/);
        }
      }),
    );
  });
});
