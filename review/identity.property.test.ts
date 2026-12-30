import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { jwtTimes, signedIn } from './identity.ts';

const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url');

describe('jwtTimes', () => {
  it('never throws, and reads back what a token holds', async () => {
    await fc.assert(
      fc.property(fc.string(), (text) => {
        const times = jwtTimes(text);
        expect(times === null || times.exp > times.iat).toBe(true);
      }),
    );
    await fc.assert(
      fc.property(fc.integer({ min: 0, max: 2 ** 31 }), fc.integer({ min: 1, max: 3600 }), (iat, life) => {
        const token = `h.${encode({ iat, exp: iat + life })}.s`;
        expect(jwtTimes(token)).toEqual({ iat, exp: iat + life });
      }),
    );
  });
});

describe('signedIn', () => {
  it('always leaves a token that has not ended by its own halfway point', async () => {
    return await fc.assert(
      fc.property(
        fc.integer({ min: 60, max: 3600 }),
        fc.array(fc.integer({ min: 1, max: 600 }), { minLength: 1, maxLength: 40 }),
        async (life, steps) => {
          const file = path.join(mkdtempSync(path.join(tmpdir(), 'identity-')), 'oidc-token');
          let now = 1000;
          const mint = () => Promise.resolve(`h.${encode({ iat: now, exp: now + life })}.s`);
          const refresh = await signedIn(file, mint, () => now);
          for (const step of steps) {
            now += step;
            await refresh();
            const times = jwtTimes(readFileSync(file, 'utf8'));
            // Messages come at least every `life / 2` seconds in this run.
            expect(step > life / 2 || (times !== null && times.exp > now)).toBe(true);
          }
        },
      ),
      { numRuns: 100 },
    );
  });
});
