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
export function openKey({ role, name }: Open): string {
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

/** The route part of a key. */
export function routeOf(key: string): string {
  return key.split(' › ')[0];
}

/** A key's open pop-ups, outermost first (none for a page). */
export function openOf(key: string): Open[] {
  return key
    .split(' › ')
    .slice(1)
    .map((part) => {
      const at = part.indexOf(':');
      return { role: part.slice(0, at), name: part.slice(at + 1) };
    });
}
