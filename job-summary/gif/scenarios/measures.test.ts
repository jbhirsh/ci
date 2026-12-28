// measures.ts's wheel arithmetic, and its moves and measures-wide.ts's on a stub page
// (test-measures.ts). measures.integration.test.ts plays both in real WebKit.

import { describe, expect, it } from 'vitest';
import wide from './measures-wide.ts';
import phone, { wheelStop, wheelTurn } from './measures.ts';
import { fakePage } from './test-measures.ts';

describe('wheelStop', () => {
  it('moves by the turn, to the pixel, held between the top and the furthest the page scrolls', () => {
    expect(wheelStop(100, 50, 2000, 800)).toBe(150);
    expect(wheelStop(100, 50.6, 2000, 800)).toBe(151);
    expect(wheelStop(10, -50, 2000, 800)).toBe(0);
    expect(wheelStop(1150, 100, 2000, 800)).toBe(1200);
    expect(wheelStop(0, 50, 600, 800)).toBe(0);
  });
});

describe('wheelTurn', () => {
  it('turns nothing for a box in the window, or its top to the margin when asked', () => {
    expect(wheelTurn({ y: 100, height: 20 }, 874, false)).toBe(0);
    expect(wheelTurn({ y: 100, height: 20 }, 874, true)).toBe(84);
  });

  it('brings a box above the window to its top, and one below to its bottom', () => {
    expect(wheelTurn({ y: -50.4, height: 20 }, 874, false)).toBe(-66);
    expect(wheelTurn({ y: 850, height: 20 }, 874, false)).toBe(12);
    // At the margin is not above it: one too tall for the window goes by its bottom.
    expect(wheelTurn({ y: 16, height: 900 }, 874, false)).toBe(58);
  });

  it('turns a whole pixel, but not for less than one', () => {
    expect(wheelTurn({ y: 15, height: 20 }, 874, false)).toBe(-1);
    expect(wheelTurn({ y: 15.4, height: 20 }, 874, false)).toBe(0);
    expect(wheelTurn({ y: 100, height: 20 }, 874, false)).toBe(0);
  });
});

describe('measures, on a page that answers as told', () => {
  const GAMES = '#measures-card button.sum[data-op="games"]';
  const COLD = '#measures-card .mswitch button[data-mode="cold"]';
  const ROW = '#measures .wrow';

  it('brings the card to the top, then clicks each part, turning only for one out of view', async () => {
    const { page, gif, moves } = fakePage(
      { [`${ROW} "Games.bgg"`]: { x: 0, y: 900, width: 402, height: 40 } },
      { height: 874 },
    );
    await phone.ready?.(page, gif);
    await phone.play(page, gif);
    expect(moves).toEqual([
      `wait ${GAMES}`,
      'glide 200,120',
      'glide 200,500',
      // The card, in the window already, still goes up to its top.
      'scroll 84',
      'until Math.abs(window.scrollY - 1084) < 1',
      `click ${GAMES}`,
      // Its row, below the window, up to its bottom.
      'scroll 82',
      'until Math.abs(window.scrollY - 1082) < 1',
      `click ${ROW} "Games.bgg"`,
      `click ${COLD}`,
      `click ${ROW} "Opening the database"`,
    ]);
  });

  it('plays the same on a wide page', () => {
    expect(wide.play).toBe(phone.play);
  });
});
