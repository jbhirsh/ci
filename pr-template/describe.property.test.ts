import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { parseNumstat, repoOf } from './describe.ts';

describe('repoOf, for any remote', () => {
  const name = fc.stringMatching(/^[A-Za-z0-9_.-]{1,20}$/).filter((s) => !s.endsWith('.git'));

  it('reads back the owner and name of any URL form', async () => {
    await fc.assert(
      fc.property(name, name, (owner, repo) => {
        for (const url of [
          `https://github.com/${owner}/${repo}.git`,
          `git@github.com:${owner}/${repo}.git`,
          `http://proxy@127.0.0.1:1/git/${owner}/${repo}`,
          `https://github.com/${owner}/${repo}/`,
        ]) {
          expect(repoOf(url)).toBe(`${owner}/${repo}`);
        }
      }),
    );
  });

  it('never throws', async () => {
    await fc.assert(fc.property(fc.string(), (text) => void repoOf(text)));
  });
});

describe('parseNumstat, for any output', () => {
  it('never throws, and counts are never negative', async () => {
    await fc.assert(
      fc.property(fc.string(), (text) => {
        for (const file of parseNumstat(text)) {
          expect(file.added).toBeGreaterThanOrEqual(0);
          expect(file.removed).toBeGreaterThanOrEqual(0);
        }
      }),
    );
  });

  it('reads back the counts and path of any file', async () => {
    await fc.assert(
      fc.property(
        fc.nat(),
        fc.nat(),
        fc.string({ minLength: 1 }).filter((p) => !p.includes('\0') && !p.includes('\n')),
        (added, removed, file) => {
          expect(parseNumstat(`${added}\t${removed}\t${file}\0`)).toEqual([{ path: file, added, removed }]);
        },
      ),
    );
  });
});
