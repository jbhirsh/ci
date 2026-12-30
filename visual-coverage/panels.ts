// What the crawl finds beyond pop-ups (ci#362): panels, their tabs, and short flows. It is synced
// beside crawl.ts, which calls it as pass 4 and passes `Core`. So it imports nothing from crawl.ts.
//
// No timers decide anything: each change is read once the page has nothing left to do (settle.ts).

import { keyOf } from './keys.ts';
import type { Offered, Open, Page, Step } from './keys.ts';
import { beforeClick, click, rethrowHang, settle } from './settle.ts';
import { must } from '../lib/must.ts';

/**
 * A panel is a new visible `section` or `region` with an `aria-label` (`region:<name>`); only the
 * difference counts. A control named like crawl.ts's UNSAFE is never clicked.
 */
const PANELS = 'section[aria-label], [role="region"][aria-label]';
/**
 * Tabs, only inside panels: unselected buttons in a `tablist`, `radiogroup` or `aria-pressed`
 * group, counted when selected: `tab:<name>`.
 */
const TABS = `[role="tab"], [role="radiogroup"][aria-label] [role="radio"], [role="group"][aria-label] button[aria-pressed]`;
/**
 * Buttons that move a flow on: a name, never an app's setting. One declaring no pop-up that changes
 * the page, after filling empty number fields, is `step:<name>`, to FLOW_DEPTH.
 */
const FLOW = /^(start|begin|see results|finish)$/i;
const FLOW_DEPTH = 3;
/**
 * Pages of one route visited when the route has a panel, a tab or a flow. `everyPage` visits all;
 * keys get `page:<parameter values>` after the first.
 */
export const MAX_PAGES_PER_ROUTE = 12;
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

/** The page's enabled flow buttons, each once by name, with its place among visible buttons. */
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
  return (await page.evaluate(PANEL_NAMES)) as string[];
}

async function shapeOf(page: Page): Promise<void> {
  // Kept in the page, so it is compared there and no value is built into code.
  await page.evaluate(`(window.__shape = ${SHAPE})`);
}

/** Whether the page's shape is not the one `shapeOf` took. */
async function changedFrom(page: Page): Promise<boolean> {
  return (await page.evaluate(`(${SHAPE}) !== window.__shape`)) as boolean;
}

/**
 * Replays one tab or flow step of a click path (the other steps are crawl.ts's).
 *
 * @param page the page, with the steps before this one already replayed
 * @param step the step
 * @param ready how long its control may take (`click`)
 */
export async function panelStep(page: Page, step: Step, ready?: number): Promise<void> {
  if (step.kind === 'tab') {
    await beforeClick(page);
    await click(
      page
        .locator(PANELS)
        .locator('visible=true')
        .nth(step.panelAt as number)
        .locator(TABS)
        .locator('visible=true')
        .nth(step.nth),
      ready,
    );
  } else {
    await page.evaluate(FILL);
    await beforeClick(page);
    await click(page.locator('button').locator('visible=true').nth(step.nth), ready);
  }
  await settle(page);
}

/** What the pass takes from crawl.ts. */
export interface Core {
  /** puts the page where `steps` lead from a fresh load of the path */
  replayTo(steps: Step[]): Promise<void>;
  /** the page's visible controls that open something: name and look-alike signature, in locator order */
  triggers(): Promise<{ name: string; sig: string }[]>;
  /** clicks the nth of them, or where the one of that name is now, and returns the place */
  clickTrigger(nth: number, name: string | undefined): Promise<number>;
  /** the same-origin paths linked from the page as it is */
  links(): Promise<string[]>;
  /**
   * records an offered state (one whose key is known is dropped). True when adding left the page
   * changed, so it must be loaded again (owner.ts).
   */
  add(o: Offered): undefined | Promise<boolean>;
  /** notes a control the pass could not click */
  skip(why: string): void;
}

/**
 * Each control's id: its name and its order among its namesakes. A place would not do between two
 * loads, as a control that comes and goes moves every one after it.
 */
export const idsOf = (all: readonly { name: string }[]): string[] =>
  all.map((t, i) => JSON.stringify([t.name, all.slice(0, i).filter((o) => o.name === t.name).length]));

/** Why a control of that id was not looked at: this load lacks it. */
export const goneWhy = (id: string): string => `"${(JSON.parse(id) as [string])[0]}" (not there on every load)`;

export interface Where {
  route: string;
  path: string;
  /** opens before anything the pass finds, outermost first (an extra page's `page:` entry) */
  base: Open[];
  /**
   * the body triggers to click, by `idsOf` of `Core.triggers`. On a route's first page, those the pop-up
   * pass saw open nothing; it already skipped the unsafe.
   */
  only: ReadonlySet<string>;
}

/** The names of the visible panels in `now` that `before` lacked. */
const fresh = (before: string[], now: string[]): string[] => [...new Set(now)].filter((n) => !before.includes(n));

type Mark = (o: Omit<Offered, 'key' | 'route' | 'path'>) => Promise<void>;
type Tab = { name: string; on: boolean };

/** Offers one opened panel, then each of its other tabs, collecting the links inside. */
async function panel(
  page: Page,
  core: Core,
  { name, step, links, mark }: { name: string; step: Step; links: string[]; mark: Mark },
) {
  const open = [{ role: 'region', name }];
  links.push(...(await core.links()));
  const panelAt = (await panelsNow(page)).indexOf(name);
  const tabs = (await page.evaluate(tabsExpression(panelAt))) as Tab[];
  await mark({ open, steps: [step] });
  for (const [i, tab] of tabs.entries()) {
    if (tab.on || UNSAFE.test(tab.name)) continue;
    await core.replayTo([step]);
    const next: Step = { scope: 'body', nth: i, name: tab.name, kind: 'tab', panel: name, panelAt };
    try {
      await panelStep(page, next);
    } catch (error) {
      rethrowHang(error);
      core.skip(`"${tab.name}" (could not be clicked)`);
      continue;
    }
    const now = (await page.evaluate(tabsExpression(panelAt))) as Tab[];
    if (!now[i]?.on) continue;
    links.push(...(await core.links()));
    await mark({ open: [...open, { role: 'tab', name: tab.name }], steps: [step, next] });
  }
}

/**
 * Pass 4 on one page: panels, their tabs and flows. Returns paths linked inside a panel or tab, for
 * the crawl, and whether it found anything.
 *
 * @param page
 * @param core what crawl.ts gives
 * @param at page and targets
 */
export async function panelPass(
  page: Page,
  core: Core,
  at: Where,
): Promise<{ found: boolean; links: string[]; openers: Set<string>; triggers: { name: string; sig: string }[] }> {
  const links: string[] = [];
  const openers = new Set<string>();
  let found = false;
  const mark: Mark = async (o) => {
    const open = [...at.base, ...o.open];
    found = true;
    const changed = await core.add({
      key: keyOf(at.route, open),
      route: at.route,
      path: at.path,
      ...o,
      open,
    });
    // The page is put back where it was, so what is read next is the visitor's.
    if (changed) await core.replayTo(o.steps);
  };
  await core.replayTo([]);
  const all = await core.triggers();
  const ids = idsOf(all);
  for (const id of at.only) {
    const nth = ids.indexOf(id);
    if (nth < 0) {
      core.skip(goneWhy(id));
      continue;
    }
    const t = must(all[nth]);
    const before = await panelsNow(page);
    let place: number;
    try {
      place = await core.clickTrigger(nth, t.name);
    } catch (error) {
      rethrowHang(error);
      // Another route page may lack or cover the control: the page is restored.
      core.skip(`"${t.name}" (could not be clicked)`);
      await core.replayTo([]);
      continue;
    }
    for (const name of fresh(before, await panelsNow(page))) {
      openers.add(id);
      const step: Step = { scope: 'body', nth: place, name: t.name };
      await panel(page, core, { name, step, links, mark });
    }
    await core.replayTo([]);
  }
  await flows(page, core, [], { steps: [], depth: 0, mark });
  return { found, links, openers, triggers: all };
}

/** Walks the buttons that move a flow on, from the state `steps` lead to. */
async function flows(
  page: Page,
  core: Core,
  open: Open[],
  {
    steps,
    depth,
    mark,
  }: { steps: Step[]; depth: number; mark: (o: Omit<Offered, 'key' | 'route' | 'path'>) => Promise<void> },
): Promise<void> {
  if (depth >= FLOW_DEPTH) return;
  await core.replayTo(steps);
  // A button that waits for a number is enabled once its fields hold the sample value.
  await page.evaluate(FILL);
  await settle(page);
  const buttons = (await page.evaluate(flowButtons())) as { name: string; nth: number }[];
  for (const { name, nth } of buttons) {
    await core.replayTo(steps);
    await shapeOf(page);
    const step: Step = { scope: 'body', nth, name, kind: 'flow' };
    try {
      await panelStep(page, step);
    } catch (error) {
      rethrowHang(error);
      core.skip(`"${name}" (could not be clicked)`);
      continue;
    }
    if (!(await changedFrom(page))) continue;
    const now = [...open, { role: 'step', name }];
    await mark({ open: now, steps: [...steps, step] });
    await flows(page, core, now, { steps: [...steps, step], depth: depth + 1, mark });
  }
}
