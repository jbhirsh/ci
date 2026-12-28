import { describe, expect, it } from 'vitest';
import { quickPng } from '../../lib/test-pixels.ts';
import { PNG } from 'pngjs';
import { flatShare, mustShowSomething } from './blank.ts';

const flat = (w: number, h: number, rgba: [number, number, number, number]) => {
  const img = new PNG({ width: w, height: h });
  for (let i = 0; i < w * h * 4; i += 4) img.data.set(rgba, i);
  return img;
};

describe('flatShare: every pixel and no more', () => {
  it('is exactly 1 for a picture of transparent black, the colour a missing pixel would read as', () => {
    expect(flatShare(quickPng(flat(10, 10, [0, 0, 0, 0])))).toBe(1);
  });

  it('is null for a picture with no pixels', () => {
    expect(flatShare(quickPng(flat(0, 0, [0, 0, 0, 0])))).toBeNull();
  });
});

describe('mustShowSomething: the line is 99.5%', () => {
  it('refuses a picture exactly at it, and accepts one a pixel under it', () => {
    const drawn = (n: number) => {
      const img = flat(100, 100, [28, 28, 30, 255]);
      for (let i = 0; i < n; i++) img.data.set([255, 255, 255, 255], i * 4);
      return quickPng(img);
    };
    expect(() => mustShowSomething(drawn(50), 'mock')).toThrow('blank');
    expect(() => mustShowSomething(drawn(51), 'mock')).not.toThrow();
  });
});
