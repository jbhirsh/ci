import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { parseRecord } from './history.ts';

describe('parseRecord', () => {
  it('never throws for any text', async () => {
    await fc.assert(
      fc.property(fc.string(), (text) => {
        expect(() => parseRecord(text)).not.toThrow();
      }),
    );
  });

  it('never throws for any JSON, and keeps only valid times', async () => {
    await fc.assert(
      fc.property(
        fc.oneof(
          fc.jsonValue(),
          fc.record({
            version: fc.constant(3),
            seconds: fc.jsonValue(),
            measurements: fc.jsonValue(),
          }),
        ),
        (value) => {
          const kept = parseRecord(JSON.stringify(value));
          const times = kept?.measurements?.values ?? [];
          expect(kept === null || kept.seconds === null || kept.seconds >= 0).toBe(true);
          expect(times.every((v) => Number.isFinite(v.ms) && v.ms >= 0)).toBe(true);
        },
      ),
    );
  });
});
