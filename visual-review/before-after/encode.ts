// A screenshot as the page holds it: WebP, a data URI. @jsquash/webp is WebAssembly, so it needs
// no binary for the runner's platform and no app's copy of anything.

import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import encode, { init } from '@jsquash/webp/encode.js';
import { PIXELS } from '../../lib/pixels.ts';
import type { Encode } from './model.ts';

/** The longest side WebP holds. */
const MAX_SIDE = 16383;

/** An encoder, its WebAssembly loaded from this repo's own install. */
export async function webp(quality = 75): Promise<Encode> {
  const wasm = createRequire(import.meta.url).resolve('@jsquash/webp/codec/enc/webp_enc.wasm');
  await init(await WebAssembly.compile(readFileSync(wasm)));
  return async (image) => {
    // one very tall capture must not lose the whole page
    if (Math.max(image.width, image.height) > MAX_SIDE) {
      return `data:image/png;base64,${PIXELS.write(image).toString('base64')}`;
    }
    const data = new Uint8ClampedArray(image.data);
    const bytes = await encode(
      { data, width: image.width, height: image.height, colorSpace: 'srgb' },
      { quality, method: 2 },
    );
    return `data:image/webp;base64,${Buffer.from(bytes).toString('base64')}`;
  };
}
