// What a page offers to open: its links, its triggers and the pop-ups standing open.

import type { Locator, Open, Page, Scope } from './keys.ts';
import { CLICK_LIMIT_MS, beforeClick, click, settle } from './settle.ts';

/** A link to a file, not a page. */
const FILE = /\.(pdf|png|jpe?g|gif|webp|avif|svg|ico|zip|json|xml|txt|webmanifest|mp4|webm|mp3)$/i;

const TRIGGERS = '[aria-haspopup]:not([aria-haspopup="false"]), [aria-expanded], [aria-controls]';

const POPUPS = '[role="dialog"], [role="alertdialog"], [role="menu"], [role="listbox"]';

/**
 * A box whose list is open: what its `aria-controls` names is a pop-up too. An expanded combobox's
 * list counts whatever its role: suggestions holding buttons are a `group`.
 */
const EXPANDED_BOX = '[role="combobox"][aria-expanded="true"][aria-controls]';

// What runs in the page is text, not a function. Stryker instruments function source, which the
// page cannot run (stryker.config.json).

/** Every link's address. */
const LINKS = `[...document.querySelectorAll('a[href]')].map((a) => a.href)`;

/**
 * The visible pop-ups in document order, so the last is innermost: POPUPS's roles and expanded
 * boxes' lists. A closed one kept in the page is left out, so never innermost.
 */
const POPUP_LIST = `(() => {
  const all = new Set(document.querySelectorAll(${JSON.stringify(POPUPS)}));
  for (const box of document.querySelectorAll(${JSON.stringify(EXPANDED_BOX)}))
    for (const id of box.getAttribute('aria-controls').split(/\\s+/)) {
      const el = id ? document.getElementById(id) : null;
      if (el) all.add(el);
    }
  return [...all]
    .filter((el) => {
      const r = el.getBoundingClientRect();
      const style = getComputedStyle(el);
      return r.width > 0 && r.height > 0 && style.visibility !== 'hidden' && style.display !== 'none';
    })
    .sort((a, b) => (a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1));
})()`;

/**
 * Where the innermost pop-up is, for a locator. A box's list goes by id, as no role selector finds
 * it. Others go by their place among POPUPS's matches.
 */
const INNERMOST = `(() => {
  const list = ${POPUP_LIST};
  const top = list[list.length - 1];
  if (!top.matches(${JSON.stringify(POPUPS)})) return { id: top.id };
  return { nth: [...document.querySelectorAll(${JSON.stringify(POPUPS)})].indexOf(top) };
})()`;

/** The visible pop-ups, each as its role and name (a box's list with no role is a `list`). */
const OPEN_NOW = `${POPUP_LIST}
  .map((el) => {
    const labelled = el.getAttribute('aria-labelledby');
    const byId = labelled
      ? labelled.split(/\\s+/).map((id) => document.getElementById(id)?.textContent ?? '').join(' ')
      : '';
    const name = el.getAttribute('aria-label') || byId || el.querySelector('h1, h2, h3')?.textContent || '';
    return { role: el.getAttribute('role') || 'list', name: name.replace(/\\s+/g, ' ').trim() };
  })`;

/** The visible triggers under the page body or the topmost pop-up. */
const triggersExpression = (scope: Scope): string => `(() => {
  const popups = ${POPUP_LIST};
  const root = ${scope === 'body' ? 'document.body' : 'popups[popups.length - 1]'};
  // A pop-up still on its way after the click that opens it offers nothing yet.
  if (!root) return [];
  return [...root.querySelectorAll(${JSON.stringify(TRIGGERS)})]
    .filter((el) => {
      const r = el.getBoundingClientRect();
      return r.width > 0 && r.height > 0;
    })
    .map((el) => ({
      name: (el.getAttribute('aria-label') || el.textContent || '').replace(/\\s+/g, ' ').trim().slice(0, 80),
      inAlert: el.closest('[role="alertdialog"]') !== null,
      sig: [el.tagName, el.getAttribute('role'), el.getAttribute('aria-haspopup'), el.className].join('|'),
    }));
})()`;

/** The same-origin paths linked from the loaded page, query and hash dropped. */
export async function linksOf(page: Page, origin: string): Promise<string[]> {
  const hrefs = (await page.evaluate(LINKS)) as string[];
  const out: string[] = [];
  for (const h of hrefs) {
    const u = new URL(h, origin);
    if (u.origin === origin && !FILE.test(u.pathname)) out.push(u.pathname);
  }
  return out;
}

/** What is open now, as `role:name` for each visible pop-up. */
export async function openNow(page: Page): Promise<Open[]> {
  return (await page.evaluate(OPEN_NOW)) as Open[];
}

/** The visible triggers inside `scope`: each one's name, and whether it sits in an alert dialog. */
export async function triggersOf(page: Page, scope: Scope): Promise<{ name: string; inAlert: boolean; sig: string }[]> {
  return (await page.evaluate(triggersExpression(scope))) as {
    name: string;
    inAlert: boolean;
    sig: string;
  }[];
}

/** The nth visible trigger inside `scope`, in the order `triggersOf` lists them. */
async function triggerLocator(page: Page, scope: Scope, nth: number, ready: number): Promise<Locator> {
  let root = page.locator('body');
  if (scope === 'popup') {
    // The same pop-up triggersExpression reads from, once one is open (a condition wait, its limit only a hang's end).
    await page.waitForFunction(`(${POPUP_LIST}).length > 0`, undefined, {
      timeout: ready,
    });
    const at = (await page.evaluate(INNERMOST)) as { id: string } | { nth: number };
    root = 'id' in at ? page.locator(`[id=${JSON.stringify(at.id)}]`) : page.locator(POPUPS).nth(at.nth);
  }
  return root.locator(TRIGGERS).locator('visible=true').nth(nth);
}

/**
 * The place of the control named `name` that is nearest `nth`, if any has that name. Controls
 * before it can differ between loads, such as a pill for folded keywords.
 */
export async function placeOf(page: Page, scope: Scope, nth: number, name: string): Promise<number | undefined> {
  const names = (await triggersOf(page, scope)).map((t) => t.name);
  const same = names.flatMap((n, i) => (n === name ? [i] : []));
  return same.sort((a, b) => Math.abs(a - nth) - Math.abs(b - nth))[0];
}

/**
 * Clicks the nth trigger, and waits out what that sets going. With `name`, it clicks where that
 * control is now (`placeOf`), and throws once it has gone. Returns the place it clicked.
 */
export async function clickTrigger(
  page: Page,
  scope: Scope,
  nth: number,
  name: string | undefined,
  ready = CLICK_LIMIT_MS,
): Promise<number> {
  const place = name === undefined ? nth : await placeOf(page, scope, nth, name);
  if (place === undefined) throw new Error(`"${name}" has gone`);
  await beforeClick(page);
  await click(await triggerLocator(page, scope, place, ready), ready);
  await settle(page);
  return place;
}
