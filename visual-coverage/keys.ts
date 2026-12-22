// What a visual shot or an offered screen is called, so the crawl's list of
// what an app offers and the fixture's list of what the visual run shows can
// be compared (visual-coverage/compare.ts).
//
// A key is a route pattern, and for a sheet, menu or dialog opened on it,
// the role and accessible name of each open one, outermost first:
//
//   /rules/:slug
//   /rules/:slug › dialog:Kingdom cards
//   /rules/:slug › dialog:Kingdom cards › menu:View
//
// The route pattern is the router's own (`/poll/:id`, never `/poll/ab12…`),
// so a capability id in an address never reaches a report or a file name.
// Names are kept as the DOM gives them, with runs of whitespace folded: a key
// that differs only in spacing is the same screen.
//
// It also holds the types the crawl and panels.ts share (Page, Step, Offered),
// so neither imports the other's types: a dependency cycle fails an app's lint.

export interface Open {
  role: string;
  name: string;
}

/**
 * The part of Playwright's `Page` the crawl uses, so this file type-checks in
 * ci (which has `playwright`) and in an app (which has `@playwright/test`)
 * alike, and a test can hand it a real page from either.
 */
export interface Page {
  goto(url: string, options?: { waitUntil?: 'load' }): Promise<{ headers(): Record<string, string> } | null>;
  evaluate(expression: string): Promise<unknown>;
  locator(selector: string): Locator;
  waitForFunction(expression: string, arg: undefined, options: { timeout: number }): Promise<unknown>;
}
export interface Locator {
  locator(selector: string): Locator;
  nth(n: number): Locator;
  last(): Locator;
  click(options?: { timeout: number }): Promise<void>;
}

/** Where a trigger is looked for: the whole page, or the innermost open pop-up. */
export type Scope = 'body' | 'popup';

/** One step of a click path: the nth trigger of the page, or of the pop-up opened by the step before. */
export interface Step {
  /** where the trigger lives: the page, or the pop-up opened by the step before */
  scope: Scope;
  /** the trigger's index among `TRIGGERS` inside the scope */
  nth: number;
  /** the trigger's name, for the report */
  name: string;
  /** absent for a click on a trigger; a tab of a panel or a button of a flow (panels.ts) */
  kind?: 'tab' | 'flow';
  /** for a tab, the panel it is in: its name (for the report) and its place among the visible panels */
  panel?: string;
  panelAt?: number;
}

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
}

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

/** The shot's name for a key and a theme: lower case words joined by dashes, no address in it. */
export function shotName(key: string, theme: string): string {
  const words = key
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '');
  return `route-${words || 'home'}-${theme}`;
}
