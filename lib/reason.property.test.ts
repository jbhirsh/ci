import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { isReason } from './reason.ts';

// A reason is whatever someone wrote beside a setting.
describe('isReason, for any text', () => {
  it('never throws', async () => {
    await fc.assert(
      fc.property(fc.string(), (text) => {
        expect(() => isReason(text)).not.toThrow();
      }),
    );
  });

  it('never take a version label alone for a reason', async () => {
    const label = fc
      .tuple(fc.constantFrom('', 'v'), fc.nat(99), fc.nat(99), fc.nat(99))
      .map(([v, a, b, c]) => `${v}${a}.${b}.${c}`);
    await fc.assert(
      fc.property(label, (l) => {
        expect(isReason(` ${l}`)).toBe(false);
      }),
    );
  });
});
