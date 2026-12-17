// Route patterns from the paths a crawl found, and a path's pattern back.
//
// An app's router knows `/rules/:slug`; a browser only ever sees
// `/rules/catan`. The crawl reads the paths of every same-origin link it
// finds and folds them: a segment that looks like an id (a number, a UUID,
// a hex string of eight or more) is `:id`, and a segment that is one of at
// least three different values under the same parent is `:param` (never the
// first segment: `/rules`, `/score` and `/timer` are three pages, not one). So
// `/rules/catan`, `/rules/pandemic` and `/rules/risk` are one `/rules/:param`,
// while a lone `/rules/new` stays `/rules/new`. A path with fewer than three
// siblings is therefore its own pattern: a route with only two items in the
// crawl keeps their two paths, never a wrongly folded one.
//
// The visual run records the concrete path of each shot, and `patternOf`
// gives it the pattern the crawl found, so an address never has to be
// guessed at from the shot alone.

/** How many different values under one parent make a parameter. */
export const PARAM_AT = 3;

const idLike = (seg: string): boolean =>
  /^\d+$/.test(seg) || /^[0-9a-f]{8,}$/i.test(seg) || /^[0-9a-f]{8}-[0-9a-f-]{27}$/i.test(seg);

const segments = (path: string): string[] =>
  path.split('?')[0].split('#')[0].split('/').filter(Boolean);

/**
 * The patterns of a set of concrete paths.
 *
 * @param paths the same-origin paths the crawl found
 */
export function inferPatterns(paths: readonly string[]): string[] {
  const all = [...new Set(paths.map((p) => segments(p).join('/')))].map((p) => p.split('/'));
  // Under each parent (its segments as written, an id as `:id`), the different next segments.
  const siblings = new Map<string, Set<string>>();
  const keyOf = (segs: string[]) => segs.map((s) => (idLike(s) ? ':id' : s)).join('/');
  for (const segs of all) {
    for (let i = 1; i < segs.length; i += 1) {
      const parent = keyOf(segs.slice(0, i));
      siblings.set(parent, (siblings.get(parent) ?? new Set()).add(segs[i]));
    }
  }
  const patterns = all.map((segs) => {
    const out = segs.map((seg, i) => {
      if (idLike(seg)) return ':id';
      // Never the first segment: `/rules`, `/score` and `/timer` are three pages, not one.
      const many = i > 0 && (siblings.get(keyOf(segs.slice(0, i))) as Set<string>).size >= PARAM_AT;
      return many ? ':param' : seg;
    });
    return `/${out.join('/')}`;
  });
  return [...new Set(patterns)].sort();
}

/** Whether a concrete path's segments fit the pattern's, a parameter taking any one. */
const fits = (pattern: string, path: string): boolean => {
  const want = pattern.split('/').filter(Boolean);
  const got = path.split('/').filter(Boolean);
  return want.length === got.length && want.every((w, i) => w.startsWith(':') || w === got[i]);
};

/**
 * The pattern a concrete path belongs to: the most specific one that
 * matches (a static segment beats a parameter), else the path itself.
 *
 * @param path a concrete path
 * @param patterns the crawl's patterns
 */
export function patternOf(path: string, patterns: readonly string[]): string {
  const clean = `/${segments(path).join('/')}`;
  const hits = patterns.filter((p) => fits(p, clean));
  hits.sort(
    (a, b) =>
      a.split('/').filter((s) => s.startsWith(':')).length -
      b.split('/').filter((s) => s.startsWith(':')).length,
  );
  return hits[0] ?? clean;
}
