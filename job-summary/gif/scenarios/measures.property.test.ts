import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { MARGIN, wheelStop, wheelTurn } from './measures.ts';

/** A length the browser reports, in CSS pixels: fractional on a dense screen. */
const px = fc.double({ min: 0, max: 1e6, noNaN: true, noDefaultInfinity: true });
/** A turn of the wheel, either way, in whole pixels as the scenario turns it. */
const turn = fc.integer({ min: -1e6, max: 1e6 });

describe('wheelStop', () => {
  it('stops on a whole pixel, between the top and the furthest the page scrolls', async () => {
    await fc.assert(
      fc.property(px, turn, px, px, (scrollY, dy, scrollHeight, innerHeight) => {
        const stop = wheelStop(scrollY, dy, scrollHeight, innerHeight);
        expect(Number.isInteger(stop)).toBe(true);
        expect(stop).toBeGreaterThanOrEqual(0);
        expect(stop).toBeLessThanOrEqual(Math.max(0, Math.round(scrollHeight - innerHeight)));
      }),
      { numRuns: 500 },
    );
  });

  it('moves by the whole turn when the page has room for it', async () => {
    await fc.assert(
      fc.property(px, turn, px, (scrollY, dy, innerHeight) => {
        // A page long enough for the turn, and a turn that stays below the top.
        fc.pre(scrollY + dy >= 0);
        const scrollHeight = scrollY + Math.abs(dy) + innerHeight + 1;
        expect(wheelStop(scrollY, dy, scrollHeight, innerHeight)).toBe(Math.round(scrollY + dy));
      }),
      { numRuns: 500 },
    );
  });
});

/** Where a box is, from the window's top: above it, in it or below it. */
const y = fc.double({ min: -1e5, max: 1e5, noNaN: true, noDefaultInfinity: true });
/** How high a box is. */
const tall = fc.double({ min: 0, max: 2000, noNaN: true, noDefaultInfinity: true });
/** How high the window is: a phone's or wider, standing or lying. */
const windowHeight = fc.integer({ min: 100, max: 3000 });

describe('wheelTurn', () => {
  it('turns whole pixels, a box asked to the top to within a pixel of the margin', async () => {
    await fc.assert(
      fc.property(y, tall, windowHeight, (boxY, height, inner) => {
        const turn = wheelTurn({ y: boxY, height }, inner, true);
        expect(Number.isInteger(turn)).toBe(true);
        expect(Math.abs(boxY - turn - MARGIN)).toBeLessThanOrEqual(1);
      }),
      { numRuns: 500 },
    );
  });

  it('brings a box that fits to within a pixel of the margins, and leaves one in them alone', async () => {
    await fc.assert(
      fc.property(y, tall, windowHeight, (boxY, height, inner) => {
        fc.pre(height + 2 * MARGIN <= inner);
        const turn = wheelTurn({ y: boxY, height }, inner, false);
        expect(Number.isInteger(turn)).toBe(true);
        const after = boxY - turn;
        expect(after).toBeGreaterThanOrEqual(MARGIN - 1);
        expect(after + height).toBeLessThanOrEqual(inner - MARGIN + 1);
        if (boxY >= MARGIN && boxY + height <= inner - MARGIN) expect(turn).toBe(0);
      }),
      { numRuns: 500 },
    );
  });
});
