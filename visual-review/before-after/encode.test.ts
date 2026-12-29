import { PNG } from 'pngjs';
import { describe, expect, it } from 'vitest';
import { webp } from './encode.ts';

describe('webp', () => {
  it('turns pixels into a WebP data URI', async () => {
    const encode = await webp();
    const src = await encode({ width: 4, height: 4, data: Buffer.alloc(64, 200) });
    expect(src.startsWith('data:image/webp;base64,')).toBe(true);
    expect(Buffer.from(src.split(',')[1], 'base64').subarray(8, 12).toString()).toBe('WEBP');
  });

  it('encodes at the quality asked for', async () => {
    const noisy = new PNG({ width: 64, height: 64 });
    for (let i = 0; i < noisy.data.length; i++) noisy.data[i] = (i * 97) % 251;
    const [low, high] = [await webp(5), await webp(95)];
    expect((await low(noisy)).length).toBeLessThan((await high(noisy)).length);
  });

  it('encodes up to the longest side WebP holds', async () => {
    const low = await webp(5);
    expect(await low(new PNG({ width: 1, height: 16383 }))).toContain('data:image/webp');
  });

  it('keeps a picture too tall for WebP as a PNG', async () => {
    const encode = await webp();
    const src = await encode(new PNG({ width: 1, height: 16384 }));
    expect(src.startsWith('data:image/png;base64,')).toBe(true);
  });
});
