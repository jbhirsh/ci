// What the crawl finds beyond pop-ups (ci#362): a panel a control reveals, the
// tabs inside it, and short flows (Start, then See results). Synced into each
// app beside crawl.ts, which calls it as pass 4 and hands it what it needs
// (`Core`), so the two files import nothing from each other at run time.
//
//   Panels. A click that leaves a new visible named `section` or `region`
//   (an `aria-label` on it) is a panel, recorded as `region:<name>`. Only the
//   difference from before the click counts, so a page's own regions never
//   stand for one.
//   Tabs. Inside a panel only, every button that is not selected in a named
//   `tablist`, `radiogroup` or group of `aria-pressed` buttons is clicked
//   once, and counts when its selected state flips: `tab:<name>`.
//   Flows. A button on the page that opens nothing but changes it, and whose
//   name says it moves a flow on (FLOW), is clicked after every empty number
//   field got one sample value: `step:<name>`, up to FLOW_DEPTH deep.
//   More pages. A route with a panel, tab or flow is visited on up to
//   MAX_PAGES_PER_ROUTE pages, each key starting `page:<last path segment>`
//   after the first, so each game's own page gets its own shots. crawl.ts
//   picks what each of those pages clicks. An app that asks for every page
//   (`everyPage`) has no such limit.
//
// A control named like UNSAFE (crawl.ts) is never clicked. Nothing here waits
// for a time: a click waits for the page's own change (a condition wait whose
// limit only decides "nothing changed").

import { keyOf } from './keys.ts';
import type { Offered, Open, Page, Step } from './keys.ts';

const PANELS = 'section[aria-label], [role="region"][aria-label]';
const TABS = `[role="tab"], [role="radiogroup"][aria-label] [role="radio"], [role="group"][aria-label] button[aria-pressed]`;
/** Buttons that move a flow on: a name, never an app's setting. */
const FLOW = /^(start|begin|see results|finish)$/i;
const FLOW_DEPTH = 3;
/** Pages of one route visited when the route has a panel, a tab or a flow. */
export const MAX_PAGES_PER_ROUTE = 12;
/** How long a click waits for the page to change: a limit, never the success path. */
const CHANGE_LIMIT_MS = 1500;
const CLICK_LIMIT_MS = 3000;
const UNSAFE = /\b(delete|remove|sign out|log out|discard|reset|clear|erase)\b/i;

const VISIBLE = `(el) => {
  const r = el.getBoundingClientRect();
  const s = getComputedStyle(el);
  return r.width > 0 && r.height > 0 && s.visibility !== 'hidden' && s.display !== 'none';
}`;
const LABEL = `(el) => (el.getAttribute('aria-label') || el.textContent || '').replace(/\\s+/g, ' ').trim().slice(0, 80)`;

/** A string as a page-side literal; the two line separators JSON leaves raw are escaped. */
export const literal = (text: string): string =>
  JSON.stringify(text)
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029');

/** The visible named panels, as their names. */
const PANEL_NAMES = `(() => {
  const visible = ${VISIBLE};
  return [...document.querySelectorAll(${literal(PANELS)})]
    .filter(visible)
    .map((el) => el.getAttribute('aria-label').replace(/\\s+/g, ' ').trim());
})()`;

/** The tabs of the nth visible panel: each one's name and whether it is selected. */
const tabsExpression = (at: number): string => `(() => {
  const visible = ${VISIBLE};
  const label = ${LABEL};
  const panel = [...document.querySelectorAll(${literal(PANELS)})].filter(visible)[${at}];
  if (!panel) return [];
  return [...panel.querySelectorAll(${literal(TABS)})].filter(visible).map((el) => ({
    name: label(el),
    on: ['aria-selected', 'aria-checked', 'aria-pressed'].some((a) => el.getAttribute(a) === 'true'),
  }));
})()`;

/** What a page shows of a flow: its headings, its fields and its buttons. */
const SHAPE = `(() => {
  const visible = ${VISIBLE};
  const label = ${LABEL};
  const all = (sel) => [...document.querySelectorAll(sel)].filter(visible);
  return JSON.stringify([
    all('h1, h2, h3').map(label),
    all('input, textarea, select').length,
    all('button').map(label),
  ]);
})()`;

/** The page's enabled buttons that move a flow on, each once by name: its name and its place among the visible buttons. */
const flowButtons = (): string => `(() => {
  const visible = ${VISIBLE};
  const label = ${LABEL};
  const flow = new RegExp(${literal(FLOW.source)}, 'i');
  const seen = new Set();
  return [...document.querySelectorAll('button')].filter(visible).flatMap((el, nth) => {
    const name = label(el);
    if (el.disabled || el.matches('[aria-haspopup], [aria-expanded], [aria-controls]')) return [];
    if (!flow.test(name) || seen.has(name)) return [];
    seen.add(name);
    return [{ name, nth }];
  });
})()`;

/** One sample number in every empty number field, the way a person types it. */
const FILL = `(() => {
  const visible = ${VISIBLE};
  const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
  for (const el of document.querySelectorAll('input[type="number"], input[inputmode="numeric"], input[role="spinbutton"]')) {
    if (!visible(el) || el.value !== '') continue;
    set.call(el, '1');
    el.dispatchEvent(new Event('input', { bubbles: true }));
  }
})()`;

/** The visible panels, by name, in the order `locator(PANELS).locator('visible=true')` lists them. */
async function panelsNow(page: Page): Promise<string[]> {
  return (await page.evaluate(`(window.__panels = ${PANEL_NAMES})`)) as string[];
}

async function shapeOf(page: Page): Promise<void> {
  // Kept in the page, so a wait can compare with it and no value is built into code.
  await page.evaluate(`(window.__shape = ${SHAPE})`);
}

/** Waits until the page's shape is not the one `shapeOf` took; false when it did not change within the limit. */
async function changedFrom(page: Page): Promise<boolean> {
  try {
    await page.waitForFunction(`(${SHAPE}) !== window.__shape`, undefined, { timeout: CHANGE_LIMIT_MS });
    return true;
  } catch {
    return false;
  }
}

/**
 * Replays one tab or flow step of a click path (the other steps are crawl.ts's).
 *
 * @param page the page, with the steps before this one already replayed
 * @param step the step
 */
export async function panelStep(page: Page, step: Step): Promise<void> {
  if (step.kind === 'tab') {
    await page
      .locator(PANELS)
      .locator('visible=true')
      .nth(step.panelAt as number)
      .locator(TABS)
      .locator('visible=true')
      .nth(step.nth)
      .click({ timeout: CLICK_LIMIT_MS });
    return;
  }
  await page.evaluate(FILL);
  await page.locator('button').locator('visible=true').nth(step.nth).click({ timeout: CLICK_LIMIT_MS });
}

/** What the pass takes from crawl.ts. */
export interface Core {
  /** puts the page where `steps` lead from a fresh load of the path */
  replayTo(steps: Step[]): Promise<void>;
  /** the page's visible controls that open something: name and look-alike signature, in locator order */
  triggers(): Promise<{ name: string; sig: string }[]>;
  /** clicks the nth of them */
  clickTrigger(nth: number): Promise<void>;
  /** the same-origin paths linked from the page as it is */
  links(): Promise<string[]>;
  /** records an offered state (one whose key is known is dropped) */
  add(o: Offered): void;
}

export interface Where {
  route: string;
  path: string;
  /** opens before anything the pass finds, outermost first (an extra page's `page:` entry) */
  base: Open[];
  /**
   * the body triggers to click, by place in `Core.triggers`: on a route's first page the ones the pop-up
   * pass, which has already skipped the unsafe, saw open nothing
   */
  only: Set<number>;
}

/** The names of the visible panels in `now` that `before` lacked. */
const fresh = (before: string[], now: string[]): string[] => [...new Set(now)].filter((n) => !before.includes(n));

/**
 * Pass 4 on one page: the panels its controls open, each panel's tabs, and
 * the page's flows. Returns the paths it found linked inside a panel or a
 * tab, for the crawl to load, and whether it found anything.
 *
 * @param page the page
 * @param core what crawl.ts gives
 * @param at the page and what to look at
 */
export async function panelPass(
  page: Page,
  core: Core,
  at: Where,
): Promise<{ found: boolean; links: string[]; openers: Set<number>; triggers: { name: string; sig: string }[] }> {
  const links: string[] = [];
  const openers = new Set<number>();
  let found = false;
  const mark = (o: Omit<Offered, 'key' | 'route' | 'path'>): void => {
    const open = [...at.base, ...o.open];
    found = true;
    core.add({
      key: keyOf(at.route, open),
      route: at.route,
      path: at.path,
      ...o,
      open,
    });
  };
  await core.replayTo([]);
  const all = await core.triggers();
  for (const nth of at.only) {
    const t = all[nth];
    const before = await panelsNow(page);
    try {
      await core.clickTrigger(nth);
    } catch {
      // Another page of the route may lack the control, or have it covered: the page is put back as it was.
      await core.replayTo([]);
      continue;
    }
    // A condition wait on the page's own change: a panel appears.
    try {
      await page.waitForFunction(`(${PANEL_NAMES}).some((n) => !window.__panels.includes(n))`, undefined, {
        timeout: CHANGE_LIMIT_MS,
      });
    } catch {
      await core.replayTo([]);
      continue;
    }
    for (const name of fresh(before, await panelsNow(page))) {
      openers.add(nth);
      const step: Step = { scope: 'body', nth, name: t.name };
      const open = [{ role: 'region', name }];
      mark({ open, steps: [step] });
      links.push(...(await core.links()));
      const panelAt = (await panelsNow(page)).indexOf(name);
      const tabs = (await page.evaluate(tabsExpression(panelAt))) as {
        name: string;
        on: boolean;
      }[];
      for (const [i, tab] of tabs.entries()) {
        if (tab.on || UNSAFE.test(tab.name)) continue;
        await core.replayTo([step]);
        const next: Step = {
          scope: 'body',
          nth: i,
          name: tab.name,
          kind: 'tab',
          panel: name,
          panelAt,
        };
        try {
          await panelStep(page, next);
        } catch {
          continue;
        }
        const now = (await page.evaluate(tabsExpression(panelAt))) as {
          name: string;
          on: boolean;
        }[];
        if (!now[i]?.on) continue;
        mark({ open: [...open, { role: 'tab', name: tab.name }], steps: [step, next] });
        links.push(...(await core.links()));
      }
    }
    await core.replayTo([]);
  }
  await flows(page, core, [], [], 0, mark);
  return { found, links, openers, triggers: all };
}

/** Walks the buttons that move a flow on, from the state `steps` lead to. */
async function flows(
  page: Page,
  core: Core,
  open: Open[],
  steps: Step[],
  depth: number,
  mark: (o: Omit<Offered, 'key' | 'route' | 'path'>) => void,
): Promise<void> {
  if (depth >= FLOW_DEPTH) return;
  await core.replayTo(steps);
  // A button that waits for a number is enabled once its fields hold the sample value.
  await page.evaluate(FILL);
  const buttons = (await page.evaluate(flowButtons())) as { name: string; nth: number }[];
  for (const { name, nth } of buttons) {
    await core.replayTo(steps);
    await shapeOf(page);
    const step: Step = { scope: 'body', nth, name, kind: 'flow' };
    try {
      await panelStep(page, step);
    } catch {
      continue;
    }
    if (!(await changedFrom(page))) continue;
    const now = [...open, { role: 'step', name }];
    mark({ open: now, steps: [...steps, step] });
    await flows(page, core, now, [...steps, step], depth + 1, mark);
  }
}
