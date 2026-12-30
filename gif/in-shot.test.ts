// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { clickInShot, forgetTop, isPinned, isStill, scrollRoom } from './in-shot.ts';
import { click, glide, scroll } from './moves.ts';
import type { Locator, Page } from 'playwright';

vi.mock('./moves.ts', () => ({ click: vi.fn(), glide: vi.fn(), scroll: vi.fn() }));

const { document } = globalThis;

/** A page 402×874 with one target, `y` down it. */
function fakes({
  y,
  pinned = false,
  room = { up: 10_000, down: 10_000 },
}: {
  y?: number;
  pinned?: boolean;
  room?: object;
}) {
  const waited: unknown[] = [];
  const target = {
    waitFor: async () => {},
    boundingBox: () => Promise.resolve(y === undefined ? null : { x: 20, y, width: 60, height: 40 }),
    elementHandle: () => Promise.resolve('handle'),
    evaluate: (fn: unknown) => Promise.resolve(fn === isPinned ? pinned : undefined),
  } as unknown as Locator;
  const page = {
    viewportSize: () => ({ width: 402, height: 874 }),
    evaluate: () => Promise.resolve(room),
    waitForFunction: (...args: unknown[]) => Promise.resolve(void waited.push(args)),
  } as unknown as Page;
  return { page, target, waited };
}

beforeEach(() => vi.clearAllMocks());

describe('clickInShot', () => {
  const wheeled = () => vi.mocked(scroll).mock.calls.map(([, dy]) => dy);

  it('clicks a target well in the window without scrolling, once it has stopped', async () => {
    const { page, target, waited } = fakes({ y: 300 });
    await clickInShot(page, target);
    expect(wheeled()).toEqual([]);
    expect(waited).toEqual([[isStill, 'handle', { polling: 'raf' }]]);
    expect(click).toHaveBeenCalledWith(page, target, { ms: 0 });
  });

  it('scrolls a target below the window to its middle, from the middle of the screen', async () => {
    const { page, target, waited } = fakes({ y: 990, room: { up: 0, down: 0 } });
    await clickInShot(page, target);
    expect(glide).toHaveBeenNthCalledWith(1, page, { x: 201, y: 437 });
    expect(wheeled()).toEqual([573]);
    expect(waited).toHaveLength(2);
  });

  it.each([
    ['as far as the page can', 800, { up: 0, down: 50 }, [50]],
    ['not at all on a page that cannot move', 800, { up: 0, down: 0 }, []],
    ['back up as far as the page can', 10, { up: 30, down: 0 }, [-30]],
  ])('moves a target already in the window %s', async (_name, y, room, expected) => {
    const { page, target } = fakes({ y, room });
    await clickInShot(page, target);
    expect(wheeled()).toEqual(expected);
  });

  it.each([
    ['its top on the margin', 60, []],
    ['its bottom on the margin', 714, []],
    ['its bottom past the margin', 740, [323]],
  ])('scrolls only past the margins: %s', async (_name, y, expected) => {
    const { page, target } = fakes({ y });
    await clickInShot(page, target);
    expect(wheeled()).toEqual(expected);
  });

  it.each([
    ['at the very top', 0, []],
    ['at the very bottom', 834, []],
    ['above the window', -200, [-617]],
  ])('counts a target %s as in the window or not', async (_name, y, expected) => {
    const { page, target } = fakes({ y, room: { up: 0, down: 0 } });
    await clickInShot(page, target);
    expect(wheeled()).toEqual(expected);
  });

  it('leaves a pinned target that is in the window, and scrolls for one outside it', async () => {
    const bar = fakes({ y: 810, pinned: true });
    await clickInShot(bar.page, bar.target);
    expect(wheeled()).toEqual([]);
    const off = fakes({ y: 900, pinned: true });
    await clickInShot(off.page, off.target);
    expect(wheeled()).toEqual([483]);
  });

  it('leaves a target with no box to its click', async () => {
    const { page, target } = fakes({});
    await clickInShot(page, target);
    expect(wheeled()).toEqual([]);
  });
});

describe('what runs in the page', () => {
  it('finds a fixed or sticky box round an element', () => {
    document.body.innerHTML =
      '<div style="position:sticky"><button id="a"></button></div><button id="b"></button><button id="c" style="position:fixed"></button>';
    expect(isPinned(document.getElementById('a')!)).toBe(true);
    expect(isPinned(document.getElementById('c')!)).toBe(true);
    expect(isPinned(document.getElementById('b')!)).toBe(false);
  });

  it('measures the room left, in whole pixels', () => {
    vi.spyOn(document.documentElement, 'scrollHeight', 'get').mockReturnValue(1000);
    vi.stubGlobal('innerHeight', 700);
    vi.stubGlobal('scrollY', 299.6);
    expect(scrollRoom()).toEqual({ up: 300, down: 0 });
    vi.unstubAllGlobals();
  });

  it('calls an element still once it is in the window at the same place twice', () => {
    vi.stubGlobal('innerHeight', 700);
    let top = 10;
    const el = { getBoundingClientRect: () => ({ top, bottom: top + 40 }) } as unknown as Element;
    expect(isStill(el)).toBe(false);
    expect(isStill(el)).toBe(true);
    forgetTop(el);
    expect(isStill(el)).toBe(false);
    // The window's own edges count as in it.
    for (const [at, inside] of [
      [0, true],
      [660, true],
      [-1, false],
      [690, false],
    ] as const) {
      top = at;
      isStill(el);
      expect(isStill(el)).toBe(inside);
    }
    vi.unstubAllGlobals();
  });
});
