import { describe, expect, it } from 'vitest';
import { PNG } from 'pngjs';
import { BLANK_SHARE, flatShare, mustShowSomething } from './blank.ts';

const picture = (w: number, h: number, paint?: (img: PNG) => void) => {
  const img = new PNG({ width: w, height: h });
  for (let i = 0; i < w * h * 4; i += 4) img.data.set([28, 28, 30, 255], i);
  paint?.(img);
  return PNG.sync.write(img);
};
const dots = (n: number) => (img: PNG) => {
  for (let i = 0; i < n; i++) img.data.set([255, 255, 255, 255], i * 4);
};

describe('flatShare', () => {
  it('is 1 for a flat picture and the share of the main colour otherwise', () => {
    expect(flatShare(picture(100, 100))).toBe(1);
    expect(flatShare(picture(100, 100, dots(2500)))).toBe(0.75);
  });
  it('does not judge bytes that are not a PNG', () => {
    expect(flatShare(Buffer.from('png'))).toBeNull();
  });
});

describe('mustShowSomething', () => {
  it('refuses a flat picture and says which one', () => {
    expect(() => mustShowSomething(picture(100, 100), 'mock')).toThrow(
      'the mock picture is blank (100% one colour)',
    );
    // 49 of 10000 pixels drawn: 99.51% flat, still blank
    expect(() => mustShowSomething(picture(100, 100, dots(49)), 'build')).toThrow('blank');
  });
  it('accepts a picture with something drawn on it, and bytes it cannot read', () => {
    expect(() => mustShowSomething(picture(100, 100, dots(60)), 'mock')).not.toThrow();
    expect(() => mustShowSomething(Buffer.from('png'), 'mock')).not.toThrow();
    expect(BLANK_SHARE).toBe(0.995);
  });
});
