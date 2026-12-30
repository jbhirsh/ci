// `gif.clickInShot(page, target)` (cli.ts): brings a control into the recorded window, waits for the page to stop,
// and clicks it. The recording shows only the window.

import { click, glide, scroll } from './moves.ts';
import type { Locator, Page } from 'playwright';
import { must, present } from '../lib/must.ts';

/** Room above and below a target (phone bar) for pointer and reading. */
const TOP = 60;
const BOTTOM = 120;

/** Whether `el` sits in a fixed or sticky box, which a page scroll doesn't move. Run in the page. */
export function isPinned(el: Element): boolean {
  const { getComputedStyle } = globalThis;
  for (let at: Element | null = el; at; at = at.parentElement) {
    const { position } = getComputedStyle(at);
    if (position === 'fixed' || position === 'sticky') return true;
  }
  return false;
}

/** How far the page can still scroll each way. Run in the page. */
export function scrollRoom(): { up: number; down: number } {
  const { document, innerHeight, scrollY } = globalThis;
  return {
    up: Math.round(scrollY),
    down: Math.round(document.documentElement.scrollHeight - innerHeight - scrollY),
  };
}

/** Whether `el` is in the window and where it was a frame ago. Run in the page, once a frame. */
export function isStill(el: Element & { __prGifTop?: number }): boolean {
  const { top, bottom } = el.getBoundingClientRect();
  const still = top === el.__prGifTop;
  el.__prGifTop = top;
  return still && top >= 0 && bottom <= globalThis.innerHeight;
}

/** Forgets where `el` was, so an earlier wait's place doesn't count. Run in the page. */
export function forgetTop(el: Element & { __prGifTop?: number }): void {
  delete el.__prGifTop;
}

/** Waits frame by frame until `target` stops in the window: a click on a settling page lands beside it. */
async function stopsMoving(page: Page, target: Locator) {
  await target.evaluate(forgetTop);
  const handle = await target.elementHandle();
  await page.waitForFunction(isStill, must(handle), { polling: 'raf' });
}

/**
 * Wheel-scrolls `target` toward the middle. An in-window target moves only as far as the page can.
 * One outside may sit in a sheet's scroller: it gets the whole wheel.
 */
async function scrollIntoShot(page: Page, target: Locator) {
  await target.waitFor();
  const box = await target.boundingBox();
  if (!box) return;
  const { width, height } = present(page.viewportSize());
  if (box.y >= TOP && box.y + box.height <= height - BOTTOM) return;
  const inWindow = box.y >= 0 && box.y + box.height <= height;
  if (inWindow && (await target.evaluate(isPinned))) return;
  let dy = Math.round(box.y + box.height / 2 - height / 2);
  if (inWindow) {
    const room = await page.evaluate(scrollRoom);
    dy = Math.max(-room.up, Math.min(dy, room.down));
    if (dy === 0) return;
  }
  await glide(page, { x: width / 2, y: height / 2 });
  await scroll(page, dy);
  await stopsMoving(page, target);
}

/** Scrolls `target` into shot, glides to it, waits for the page to settle, then clicks it. */
export async function clickInShot(page: Page, target: Locator) {
  await scrollIntoShot(page, target);
  await glide(page, target);
  await stopsMoving(page, target);
  await click(page, target, { ms: 0 });
}
