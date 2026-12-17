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

export interface Open {
  role: string;
  name: string;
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
