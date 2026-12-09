import { PNG } from 'pngjs';
import { describe, expect, it } from 'vitest';
import { readPng } from './png.ts';

describe('readPng: what follows the last chunk', () => {
  it('ignores a chunk written after IEND, as every decoder does', () => {
    const img = new PNG({ width: 3, height: 2 });
    for (let i = 0; i < img.data.length; i++) img.data[i] = (i * 37) & 255;
    const good = PNG.sync.write(img);
    const junk = Buffer.concat([
      Buffer.from([0, 0, 0, 4]),
      Buffer.from('IDAT'),
      Buffer.from('junk'),
      Buffer.alloc(4),
    ]);
    const got = readPng(Buffer.concat([good, junk]));
    expect(got.width).toBe(3);
    expect(Buffer.from(got.data)).toEqual(Buffer.from(img.data));
  });
});
