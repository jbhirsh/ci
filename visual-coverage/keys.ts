// What a shot or offered screen is called, so the crawl's list and the fixture's can be compared
// (visual-coverage/compare.ts).
//
// A key is a route pattern, then each open pop-up's role and name, outermost first:
//
//   /rules/:slug
//   /rules/:slug › dialog:Kingdom cards
//   /rules/:slug › dialog:Kingdom cards › menu:View
//
// Page, Step and Offered live here: crawl.ts and panels.ts importing each other's types would be a
// cycle, failing lint.

export interface Open {
  role: string;
  name: string;
}

/**
 * The part of Playwright's `Page` the crawl uses. It type-checks in ci (`playwright`) and apps
 * (`@playwright/test`), and tests can pass either's page.
 */
export interface Page {
  goto(url: string, options?: { waitUntil?: 'load' }): Promise<{ headers(): Record<string, string> } | null>;
  evaluate(expression: string): Promise<unknown>;
  locator(selector: string): Locator;
  waitForFunction(expression: string, arg: undefined, options: { timeout: number }): Promise<unknown>;
  /** its requests, which a click's end waits for (settle.ts). A fake with none waits for nothing. */
  on?(event: 'request', listener: (request: PageRequest) => void): unknown;
  on?(event: 'requestfinished', listener: (request: PageRequest) => void): unknown;
  on?(event: 'requestfailed', listener: (request: PageRequest) => void): unknown;
  addInitScript?(script: { content: string }): Promise<unknown>;
}
export interface PageRequest {
  url(): string;
  resourceType(): string;
  frame(): { parentFrame(): unknown };
}
export interface Locator {
  locator(selector: string): Locator;
  nth(n: number): Locator;
  last(): Locator;
  click(options?: { timeout: number; trial?: boolean }): Promise<void>;
}

/** Where a trigger is looked for: the whole page, or the innermost open pop-up. */
export type Scope = 'body' | 'popup';

/** One click-path step: the nth trigger of the page, or of the pop-up the previous step opened. */
export interface Step {
  /** where the trigger lives: the page, or the pop-up opened by the step before */
  scope: Scope;
  /** the trigger's index among `TRIGGERS` inside the scope */
  nth: number;
  /** the trigger's name, for the report */
  name: string;
  /**
   * Absent for a click on a trigger. A panel's tab or a flow's button is panels.ts's. The switch to
   * the owner, or her press, is owner.ts's.
   */
  kind?: 'tab' | 'flow' | 'switch' | 'owner';
  /** for a tab, the panel it is in: its name (for the report) and its place among the visible panels */
  panel?: string;
  panelAt?: number;
}

/**
 * `route` is the router's own pattern (`/poll/:id`, never `/poll/ab12…`), so capability ids reach
 * no report or file name.
 */
export interface Offered {
  key: string;
  route: string;
  /** the concrete path the route's representative lives at */
  path: string;
  open: Open[];
  /** how it was reached: the clicks, from a fresh load of `path` */
  steps: Step[];
  /** reached only with the app's `saved` data in storage, so shot with it too */
  saved?: true;
  /** a pop-up's pixels hidden past its end when the search found it */
  hidden?: number;
}

/**
 * How many pixels the open dialog's body, or else the page, hides past its end, or 0. With `scroll`,
 * goes there. It is text, as Stryker instruments function source.
 */
export const foot = (scroll: boolean) => `(() => {
  const shown = (e) => { const r = e.getBoundingClientRect(); return r.width > 0 && r.height > 0; };
  const dialog = [...document.querySelectorAll('[role=dialog], [role=alertdialog], dialog[open]')].filter(shown).at(-1);
  const scrollers = dialog
    ? [dialog, ...dialog.querySelectorAll('*')].filter((e) => /auto|scroll/.test(getComputedStyle(e).overflowY) && shown(e))
    : [document.scrollingElement];
  // a few pixels are rounding, not content
  let most = 8, at = null;
  for (const e of scrollers) {
    const hidden = e.scrollHeight - e.clientHeight - e.scrollTop;
    if (hidden > most) { most = hidden; at = e; }
  }
  if (${scroll}) at?.scrollTo({ top: at.scrollHeight, behavior: 'instant' });
  return at === null ? 0 : most;
})()`;

/** Ends each key of the owner's screens, so neither she nor a visitor overwrites the other's shot. */
export const AS_OWNER: Open = { role: 'as', name: 'owner' };

/** Spacing differences are the same screen. */
const fold = (s: string): string => s.replace(/\s+/g, ' ').trim();

/** One open sheet, menu or dialog as it appears in a key. */
function openKey({ role, name }: Open): string {
  return `${fold(role).toLowerCase()}:${fold(name)}`;
}

/**
 * The key of a page and the pop-ups open on it, outermost first.
 *
 * @param route the route pattern
 * @param open what is open, outermost first
 */
export function keyOf(route: string, open: readonly Open[] = []): string {
  return [fold(route), ...open.map(openKey)].join(' › ');
}

/** What fills a route's parameters in a path (`card-deck/spades` for `/rules/:param/:param`), which names the page. */
export function pageName(route: string, path: string): string {
  const want = route.split('/').filter(Boolean);
  const got = path.split('/').filter(Boolean);
  return got.filter((_, i) => want[i].startsWith(':')).join('/');
}

/** The shot's name for a key and a theme: lower case words joined by dashes, no address in it. */
export function shotName(key: string, theme: string): string {
  const words = key
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '');
  return `route-${words || 'home'}-${theme}`;
}
