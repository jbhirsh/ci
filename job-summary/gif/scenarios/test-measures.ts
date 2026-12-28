// What the unit and integration tests of measures share.

import type { Page } from 'playwright';
import type { Helpers } from '../../../gif/cli.ts';

/** A part of the page, as the fake page places it. */
type Box = { x: number; y: number; width: number; height: number };

/** A stub page: boxes by selector and text, window and scroll, recording moves in order. */
export function fakePage(boxes: Record<string, Box | null>, viewport: { height: number } | null) {
  const moves: string[] = [];
  const at = (where: { x: number; y: number } | { key: string }) =>
    'key' in where ? where.key : `${where.x},${where.y}`;
  const page = {
    locator: (selector: string, options?: { hasText?: string }) => {
      const key = options?.hasText ? `${selector} "${options.hasText}"` : selector;
      return {
        key,
        boundingBox: async () => (key in boxes ? boxes[key] : { x: 100, y: 100, width: 200, height: 20 }),
        waitFor: async () => {
          moves.push(`wait ${key}`);
        },
        toString: () => `locator(${key})`,
      };
    },
    viewportSize: () => viewport && { width: 402, ...viewport },
    evaluate: async () => [1000, 5000, 874],
    waitForFunction: async (expression: string) => {
      moves.push(`until ${expression}`);
    },
  } as unknown as Page;
  const gif = {
    hold: async () => {},
    glide: async (_page: Page, where: { x: number; y: number }) => {
      moves.push(`glide ${at(where)}`);
      return where;
    },
    click: async (_page: Page, target: { key: string }) => {
      moves.push(`click ${at(target)}`);
      return { x: 0, y: 0 };
    },
    scroll: async (_page: Page, dy: number) => {
      moves.push(`scroll ${dy}`);
    },
  } as unknown as Helpers;
  return { page, gif, moves };
}
