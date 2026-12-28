import { describe, expect, it } from 'vitest';
import * as fc from 'fast-check';
import { luminance, mix, options, ratio, stepBefore, toHex, toRgb } from './contrast-math.ts';

describe('ratio', () => {
  it('is 21 for black on white and 1 for a colour on itself', () => {
    expect(ratio('#000000', '#ffffff')).toBe(21);
    expect(ratio('#777777', '#777777')).toBe(1);
  });
  it('matches known WCAG values', () => {
    expect(ratio('#767676', '#ffffff')).toBe(4.54);
    expect(ratio('#777777', '#ffffff')).toBe(4.48);
    expect(luminance('#ffffff')).toBeCloseTo(1, 5);
  });
  it('is the same either way round, and never under 1', async () => {
    await fc.assert(
      fc.property(fc.integer({ min: 0, max: 0xffffff }), fc.integer({ min: 0, max: 0xffffff }), (a, b) => {
        const [x, y] = [a, b].map((n) => toHex([(n >> 16) & 255, (n >> 8) & 255, n & 255]));
        expect(ratio(x, y)).toBe(ratio(y, x));
        expect(ratio(x, y)).toBeGreaterThanOrEqual(1);
      }),
    );
  });
});

describe('colours', () => {
  it('reads and writes hex, and refuses what is not one', () => {
    expect(toRgb('#0a6fe0')).toEqual([10, 111, 224]);
    expect(toHex([10, 111, 224])).toBe('#0a6fe0');
    expect(() => toRgb('blue')).toThrow('not a colour');
  });
  it('mixes part of the way', () => {
    expect(mix('#000000', '#ffffff', 0)).toBe('#000000');
    expect(mix('#000000', '#ffffff', 1)).toBe('#ffffff');
    expect(mix('#000000', '#ffffff', 0.5)).toBe('#808080');
  });
});

describe('options for a text at full strength', () => {
  it('offers three, the lightest that reaches 4.5 first, each reaching it', () => {
    const o = options('#a0a0a0', '#ffffff', 4.5, 1);
    expect(o).toHaveLength(3);
    for (const x of o) expect(x.ratio).toBeGreaterThanOrEqual(4.5);
    expect(o[0].ratio).toBeLessThan(o[1].ratio);
    expect(o[1].ratio).toBeLessThan(o[2].ratio);
  });
  it('the step lighter than the first does not reach the ratio', () => {
    const at = (t: number) => mix('#a0a0a0', '#000000', t);
    const before = stepBefore(at, '#ffffff', 4.5);
    expect(before).not.toBeNull();
    expect(ratio(before as string, '#ffffff')).toBeLessThan(4.5);
  });
  it('moves toward white on a dark background', () => {
    const o = options('#555555', '#000000', 4.5, 1);
    expect(o[0].hex > '#555555').toBe(true);
    expect(o[0].ratio).toBeGreaterThanOrEqual(4.5);
  });
  it('offers nothing when no colour can reach the ratio', () => {
    expect(options('#808080', '#808080', 22, 1)).toEqual([]);
  });
});

describe('options for a faded text', () => {
  it('offers the dimmest opacity that passes first, then two stronger', () => {
    const o = options('#000000', '#ffffff', 4.5, 0.4);
    expect(o).toHaveLength(3);
    expect(o[0].opacity).toBeLessThan(o[1].opacity as number);
    expect(o[1].opacity).toBeLessThan(o[2].opacity as number);
    for (const x of o) expect(x.ratio).toBeGreaterThanOrEqual(4.5);
  });
  it('the next dimmer step does not reach the ratio', () => {
    const at = (t: number) => mix('#ffffff', '#1d1d1f', t);
    const before = stepBefore(at, '#ffffff', 4.5);
    expect(ratio(before as string, '#ffffff')).toBeLessThan(4.5);
    const o = options('#1d1d1f', '#ffffff', 4.5, 0.5);
    expect(o[0].ratio).toBeGreaterThanOrEqual(4.5);
  });
  it('leaves out a stronger step that drops below the ratio, as a mix between two hues can', () => {
    // opacity raises red and blue while it lowers green, so the ratio dips on the way up
    const o = options('#930696', '#36e01a', 4.5, 0.5);
    expect(o.length).toBeGreaterThan(0);
    for (const x of o) expect(x.ratio).toBeGreaterThanOrEqual(4.5);
  });
  it('offers nothing when even full strength cannot reach it', () => {
    expect(options('#cccccc', '#ffffff', 4.5, 0.5)).toEqual([]);
  });
  it('for any colours: what is offered reaches the ratio, and the step dimmer does not', async () => {
    await fc.assert(
      fc.property(fc.integer({ min: 0, max: 0xffffff }), fc.integer({ min: 0, max: 0xffffff }), (a, b) => {
        const hex = (n: number) => toHex([(n >> 16) & 255, (n >> 8) & 255, n & 255]);
        const [fg, bg] = [hex(a), hex(b)];
        const o = options(fg, bg, 4.5, 0.5);
        for (const x of o) expect(x.ratio).toBeGreaterThanOrEqual(4.5);
        if (o.length) {
          const before = stepBefore((t) => mix(bg, fg, t), bg, 4.5);
          if (before !== null) expect(ratio(before, bg)).toBeLessThan(4.5);
        }
      }),
      { numRuns: 60 },
    );
  });
});

describe('toRgb strictness', () => {
  it('takes the hash or none, trims, and refuses anything around the six digits', () => {
    expect(toRgb('112233')).toEqual([17, 34, 51]);
    expect(toRgb('  #112233 ')).toEqual([17, 34, 51]);
    expect(() => toRgb('xx112233')).toThrow('not a colour');
    expect(() => toRgb('#112233ff')).toThrow('not a colour');
  });
});

describe('stepBefore edges', () => {
  const grey = (t: number) => mix('#ffffff', '#000000', t);
  it('reaches the very last step when only it passes', () => {
    expect(stepBefore(grey, '#ffffff', 21)).toBe(grey(254 / 255));
  });
  it('is null when the first step already passes, or none does', () => {
    expect(stepBefore(grey, '#ffffff', 1)).toBeNull();
    expect(stepBefore(() => '#777777', '#777777', 2)).toBeNull();
  });
});
