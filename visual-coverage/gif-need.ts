// Does a PR need GIFs, and does it have them (ci#317, step 2)? Pure: the PR's facts in, a verdict
// out. The owner clears a false alarm by ticking `**You:** No GIF needed: <reason>`; the push hook
// refuses an agent's tick.
//
// A "feature" needs a GIF, per the diff, never a label: a new key or added `src/**` motion. A
// changed scenario and marker satisfy it; new keys also need a scenario opening them.

export interface GifFacts {
  /** keys the crawl finds on the head and not on main */
  newKeys: string[];
  /** the lines each changed file adds, by path (only `src/**` is read) */
  added: Record<string, string[]>;
  /** the lines each changed file removes, by path: motion that was already there moves, it isn't new */
  removed?: Record<string, string[]>;
  /** the GIF scenarios the PR adds or changes */
  scenarios: string[];
  /** the keys each of those scenarios opened when recorded */
  opened: Record<string, string[]>;
  /** the scenarios with a `pr-gif:<scenario>` marker in the description */
  markers: string[];
  /** the description's "No GIF needed" box: absent, open, or ticked with its reason */
  waiver: { state: 'absent' } | { state: 'open'; reason: string } | { state: 'ticked'; reason: string };
}

export interface Verdict {
  /** why a GIF is needed: empty when none is */
  needs: string[];
  /** what is missing, empty when the PR is fine */
  missing: string[];
}

/**
 * Motion is `@keyframes`, `animate-*` classes, drag or touch-move handlers, or transitions of
 * transform, opacity, height, width or all. `transition-colors` doesn't count.
 */
const MOTION_TOKEN = [
  /^transition$/,
  /^transition-(all|transform|opacity|height|width)$/,
  /^transition-\[[^\]]*(transform|opacity|height|width|translate|scale|rotate|all)[^\]]*\]$/,
  /^animate-(?!none$)/,
];
const MOTION_LINE = [/@keyframes\b/g, /\b(?:onPointerMove|onTouchMove|onDrag\w*|useDrag|useSwipe\w*)\b/g];

/** Whether a line is only a comment: a note about motion adds none. */
export function isComment(line: string): boolean {
  return /^\s*(?:\/\/|\/\*|\*|\{\/\*|<!--)/.test(line);
}

/**
 * The motion a line adds, one entry each: transition or animation class, keyframes rule or drag
 * handler. Comments add none. A class in a trailing `/* ... *\/` is not read.
 */
export function motionTokens(line: string): string[] {
  if (isComment(line)) return [];
  const code = line.replace(/\/\*.*?\*\//g, ' ');
  const fromLine = MOTION_LINE.flatMap((p) => code.match(p) ?? []);
  const fromClasses = code
    .split(/[\s"'`{}();]/)
    .map((t) => t.replace(/^(?:(?:[a-z0-9-]+|\[[^\]]*\])(?:-\[[^\]]*\])?:)+/i, '').replace(/^!/, ''))
    .filter((t) => MOTION_TOKEN.some((p) => p.test(t)));
  return [...fromLine, ...fromClasses];
}

/** How many of each motion the lines hold. */
function counted(lines: string[]): Map<string, number> {
  const counts = new Map<string, number>();
  for (const t of lines.flatMap(motionTokens)) counts.set(t, (counts.get(t) ?? 0) + 1);
  return counts;
}

/**
 * The files of `src/**` with more motion than before. Motion merely moved (reflowed, re-sorted,
 * passed on) adds none, nor does a comment about it.
 */
export function motionAdded(added: Record<string, string[]>, removed: Record<string, string[]> = {}): string[] {
  return Object.entries(added)
    .filter(
      ([file]) => file.startsWith('src/') && !/\.(test|spec)\.[cm]?[jt]sx?$/.test(file) && !file.includes('__tests__/'),
    )
    .filter(([file, lines]) => {
      const before = counted(removed[file] ?? []);
      return [...counted(lines)].some(([token, n]) => n > (before.get(token) ?? 0));
    })
    .map(([file]) => file);
}

/** The mark ends an owner's key (keys.ts), so it is taken off before one key is found inside another. */
const OWNERS = ' › as:owner';
const unmarked = (key: string) => {
  const hers = key.endsWith(OWNERS);
  return { plain: hers ? key.slice(0, -OWNERS.length) : key, hers };
};

/** Whether opening `o` showed `k`: the same screen, or one inside it, for the same viewer. */
function covers(o: string, k: string): boolean {
  const [opened, wanted] = [unmarked(o), unmarked(k)];
  return (
    opened.hers === wanted.hers && (opened.plain === wanted.plain || opened.plain.startsWith(`${wanted.plain} › `))
  );
}

/**
 * The verdict for a PR.
 *
 * @param facts what the PR's diff, recordings and description say
 */
export function gifVerdict(facts: GifFacts): Verdict {
  const needs = [
    ...facts.newKeys.map((k) => `new: ${k}`),
    ...motionAdded(facts.added, facts.removed).map((f) => `motion added in ${f}`),
  ];
  if (needs.length === 0) return { needs, missing: [] };
  if (facts.waiver.state === 'ticked') {
    return facts.waiver.reason.trim()
      ? { needs, missing: [] }
      : { needs, missing: ['"No GIF needed" is ticked with no reason'] };
  }
  const missing: string[] = [];
  if (facts.scenarios.length === 0) missing.push('the PR adds or changes no GIF scenario');
  for (const s of facts.scenarios) {
    if (!facts.markers.includes(s)) missing.push(`no pr-gif:${s} marker in the description`);
  }
  const opened = new Set(facts.scenarios.flatMap((s) => facts.opened[s] ?? []));
  for (const k of facts.newKeys) {
    const covered = [...opened].some((o) => covers(o, k));
    if (!covered) missing.push(`no GIF scenario opens ${k}`);
  }
  if (missing.length > 0 && facts.waiver.state === 'absent') {
    missing.push('or add the box "- [ ] **You:** No GIF needed: <reason>" for the owner to tick');
  }
  return { needs, missing };
}
