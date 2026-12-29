import { describe, expect, it } from 'vitest';
import { quickPng } from '../../lib/test-pixels.ts';
import { inkOnWorker, withInk } from './capture.ts';
import type { Item, Screen } from './types.ts';

describe('the ink thread', () => {
  /** A white picture, 40 by 40 CSS pixels at scale 4. Its black block is 8 by 4, from (5, 6). */
  const picture = () => {
    const data = new Uint8Array(160 * 160 * 4).fill(255);
    for (let y = 24; y < 40; y++) for (let x = 20; x < 52; x++) data.set([0, 0, 0, 255], (y * 160 + x) * 4);
    return quickPng({ width: 160, height: 160, data });
  };
  const icon = { id: 'i', label: 'icon', kind: 'icon', box: { x: 0, y: 0, w: 20, h: 20 }, drawsInk: true } as Item;
  const screen: Screen = { width: 40, height: 40, items: [icon] };

  it('reads what withInk reads, in a thread of its own', async () => {
    const read = await inkOnWorker(screen, picture());
    expect(read.items[0].ink).toEqual({ x: 5, y: 6, w: 8, h: 4 });
    expect(read).toEqual(withInk(screen, picture()));
  });

  it('fails when the picture cannot be read', async () => {
    await expect(inkOnWorker(screen, Buffer.from('no picture'))).rejects.toThrow();
  });
});
