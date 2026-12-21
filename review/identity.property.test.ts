import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import fc from 'fast-check';
import { describe, it } from 'vitest';
import { jwtTimes, signedIn } from './identity.ts';

const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url');

describe('jwtTimes', () => {
  it('never throws, and reads back what a token holds', () => {
    fc.assert(
      fc.property(fc.string(), (text) => {
        const times = jwtTimes(text);
        return times === null || times.exp > times.iat;
      }),
    );
    fc.assert(
      fc.property(
        fc.integer({ min: 0, max: 2 ** 31 }),
        fc.integer({ min: 1, max: 3600 }),
        (iat, life) => {
          const token = `h.${encode({ iat, exp: iat + life })}.s`;
          const times = jwtTimes(token);
          return times?.iat === iat && times.exp === iat + life;
        },
      ),
    );
  });
});

describe('signedIn', () => {
  it('always leaves a token that has not ended by its own halfway point', () => {
    return fc.assert(
      fc.asyncProperty(
        fc.integer({ min: 60, max: 3600 }),
        fc.array(fc.integer({ min: 1, max: 600 }), { minLength: 1, maxLength: 40 }),
        async (life, steps) => {
          const file = path.join(mkdtempSync(path.join(tmpdir(), 'identity-')), 'oidc-token');
          let now = 1000;
          const mint = async () => `h.${encode({ iat: now, exp: now + life })}.s`;
          const refresh = await signedIn(file, mint, () => now);
          for (const step of steps) {
            now += step;
            await refresh();
            const times = jwtTimes(readFileSync(file, 'utf8'));
            // Messages come at least every `life / 2` seconds in this run.
            if (step <= life / 2 && !(times && times.exp > now)) return false;
          }
          return true;
        },
      ),
      { numRuns: 100 },
    );
  });
});
