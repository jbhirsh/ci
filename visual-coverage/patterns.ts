// Route patterns from the paths a crawl found, and a path's pattern back. A browser only sees
// `/rules/catan`; the router knows `/rules/:slug`. So shot paths get the crawl's pattern, never a
// guess from one shot.

/** How many different values under one parent make a parameter. */
import { must } from '../lib/must.ts';

const PARAM_AT = 3;

/**
 * An id-like segment (number, UUID, eight-plus hex) is `:id`. Three values under one parent make
 * `:param`; fewer stay their own pattern, never wrongly folded.
 */
const idLike = (seg: string): boolean =>
  /^\d+$/.test(seg) || /^[0-9a-f]{8,}$/i.test(seg) || /^[0-9a-f]{8}-[0-9a-f-]{27}$/i.test(seg);

const segments = (path: string): string[] =>
  must(must(path.split('?')[0]).split('#')[0])
    .split('/')
    .filter(Boolean);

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
      siblings.set(parent, (siblings.get(parent) ?? new Set()).add(must(segs[i])));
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

/** Whether a concrete path's segments, `got`, fit the pattern's, a parameter taking any one. */
const fits = (pattern: string, got: readonly string[]): boolean => {
  const want = pattern.split('/').filter(Boolean);
  return want.length === got.length && want.every((w, i) => w.startsWith(':') || w === got[i]);
};

/** Each path's pattern, kept by its list of patterns: a crawl asks for every path's many times over. */
const known = new WeakMap<readonly string[], Map<string, string>>();

/**
 * The pattern a concrete path belongs to: the most specific match (static beats parameter), else
 * the path itself.
 *
 * @param path a concrete path
 * @param patterns the crawl's patterns, a list never changed in place
 */
export function patternOf(path: string, patterns: readonly string[]): string {
  const of = known.get(patterns) ?? new Map<string, string>();
  known.set(patterns, of);
  const pattern = of.get(path) ?? bestOf(path, patterns);
  of.set(path, pattern);
  return pattern;
}

/** `patternOf`, worked out. */
function bestOf(path: string, patterns: readonly string[]): string {
  const got = segments(path);
  const hits = patterns.filter((p) => fits(p, got));
  hits.sort(
    (a, b) =>
      a.split('/').filter((s) => s.startsWith(':')).length - b.split('/').filter((s) => s.startsWith(':')).length,
  );
  return hits[0] ?? `/${got.join('/')}`;
}
