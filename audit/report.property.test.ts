import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { parts } from '../lib/test-parts.ts';
import { jscpdFindings, knipFindings, lycheeFindings } from './report.ts';

// A tool's report is whatever its version writes: any JSON at all.
const json = fc.jsonValue({ maxDepth: 5 });

describe('the reports, for any JSON', () => {
  it.each([
    ['knip', (r: unknown) => knipFindings(r, 'knip.json')],
    ['jscpd', (r: unknown) => jscpdFindings(r, '/repo')],
    ['lychee', lycheeFindings],
  ])('%s never throws, and has Markdown exactly when it found something', async (_, findings) => {
    await fc.assert(
      fc.property(json, (report) => {
        const { count, markdown } = findings(report);
        expect(Number.isInteger(count) && count >= 0).toBe(true);
        expect(markdown === '').toBe(count === 0);
      }),
    );
  });

  it.each(parts(4))('every broken link lychee lists is counted (part %i)', async () => {
    const failure = fc.record({ url: fc.webUrl(), status: fc.string() });
    await fc.assert(
      fc.property(fc.dictionary(fc.string({ minLength: 1 }), fc.array(failure)), (map) => {
        const expected = Object.values(map).reduce((n, f) => n + f.length, 0);
        expect(lycheeFindings({ error_map: map }).count).toBe(expected);
      }),
      { numRuns: 25 },
    );
  });
});
