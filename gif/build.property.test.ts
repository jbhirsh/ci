import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { remoteBranch } from './build.ts';

// --base is whatever the person typed: any text, and text built around a
// remote's name, which remoteBranch treats specially.
const ref = fc.oneof(
  fc.string(),
  fc
    .tuple(
      fc.constantFrom('', 'x', 'fork/', 'my', '\n'),
      fc.constantFrom('origin', 'upstream', 'other'),
      fc.constantFrom('/', '', '//'),
      fc.string(),
    )
    .map((parts) => parts.join('')),
);

describe('remoteBranch', () => {
  it('names a remote and branch that make up the whole ref, or nothing', async () => {
    await fc.assert(
      fc.property(ref, (value) => {
        const found = remoteBranch(value);
        if (found === null) return;
        expect(['origin', 'upstream']).toContain(found.remote);
        expect(found.branch).not.toBe('');
        expect(`${found.remote}/${found.branch}`).toBe(value);
      }),
    );
  });

  it('finds every origin or upstream branch that is one line', async () => {
    await fc.assert(
      fc.property(
        fc.constantFrom('origin', 'upstream'),
        fc.string({ minLength: 1 }).filter((branch) => !/[\n\r\u2028\u2029]/.test(branch)),
        (remote, branch) => {
          expect(remoteBranch(`${remote}/${branch}`)).toEqual({ remote, branch });
        },
      ),
    );
  });
});
