import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { comment, told } from './alert.ts';

// A key holds a job's or status's name, which can be any text.
const fault = fc
  .oneof(fc.string({ maxLength: 20 }), fc.constantFrom(' -->', '<!-- red-pr:', '%20', '\n'))
  .map((key) => ({ key, line: key }));
const sha = fc.stringMatching(/^[0-9a-f]{40}$/);

describe('told', () => {
  it('reads back exactly the faults a comment was written for', async () => {
    await fc.assert(
      fc.property(sha, fc.array(fault, { maxLength: 5 }), fault, (at, faults, other) => {
        const body = comment(at, faults);
        expect(told(body, at, faults)).toBe('these');
        expect(told(body, at, [other]) !== 'no').toBe(faults.some((f) => f.key === other.key));
      }),
    );
  });
});
