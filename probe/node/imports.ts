// Which imports a cold start's loading costs, from the load-only runs
// (load.ts): each run's V8 CPU profile (`node --cpu-prof`) and its hooks'
// log, read here into a table of owners and their time. Pure: run.ts
// reads the files and writes the notes.
//
// Only samples taken between the log's two marks count, `before` and
// `after` the entry's `import()`, as the profile also holds Node's own
// start-up. Both are in µs on one clock: `process.hrtime`, which V8's
// profiler also reads (CLOCK_MONOTONIC). A sample lasts until the next one
// (the last until the profile's end), cut at `after`.
//
// A sample's owner, in order:
//   1. none, for `(garbage collector)`, `(program)` and `(idle)`: they are
//      their own row, never spread over the modules;
//   2. its nearest frame with a file (a `file:` URL, or an absolute path,
//      as V8 names a CommonJS module), skipping `node:` URLs, native
//      frames (no URL) and the driver's own files, whose hooks are on
//      every load's stack;
//   3. with no such frame (Node's loader: compiling, linking, reading,
//      which is most of ESM loading), the file whose resolve or load last
//      began, by the hooks' log, until the next hook event or the end of
//      `import()`. A builtin's resolve (`node:fs`) names no file, and the
//      driver's own are skipped, so neither changes the owner;
//   4. none, before the first hook event.
// Owners are summed by package, the last `node_modules/` segment's (the
// innermost of a nested install; `@scope/name` for a scoped one), and by
// file for the app's own code, relative to the app's checkout. Each
// group's files and bytes are those its loads read, by the log.
//
// Several runs make one table: each group's median, a run without it
// counting 0. parseProfile and parseLog read any JSON and never throw: a
// file a run left broken gives nothing, not a crash.

import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { median } from '../results.ts';

/** A V8 CPU profile, as much of it as is read. */
export interface Profile {
  nodes: { id: number; functionName: string; url: string; parent: number | null }[];
  startTime: number;
  endTime: number;
  samples: number[];
  timeDeltas: number[];
}

/** One hook event: a resolve or a load that began at `t` (µs), for `url`. */
export interface HookEvent {
  t: number;
  kind: 'resolve' | 'load';
  url: string;
}

/** A load-only run's log (load.ts). */
export interface LoadLog {
  /** just before `import()`, µs */
  before: number;
  /** just after it settled, µs */
  after: number;
  events: HookEvent[];
  /** each loaded file URL's size in bytes */
  bytes: Record<string, number>;
}

/** One group's share of loading. */
interface ImportRow {
  /** a package's name, or an app file's path from the checkout */
  name: string;
  ms: number;
  files: number;
  bytes: number;
}

/** What loading cost, by group. */
export interface ImportTable {
  /** slowest first */
  rows: ImportRow[];
  /** the samples no module owns */
  unowned: number;
  /** `import()` itself, from mark to mark */
  loadMs: number;
}

/** The samples that never belong to a module. */
const UNOWNED = new Set(['(garbage collector)', '(program)', '(idle)']);

const isObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);
const finite = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

/**
 * A profile from its parsed JSON, or null when it isn't one: nodes with
 * numeric ids, and as many finite deltas as samples, each naming a node.
 */
export function parseProfile(value: unknown): Profile | null {
  if (!isObject(value) || !Array.isArray(value.nodes)) return null;
  const { startTime, endTime, samples, timeDeltas } = value;
  if (!finite(startTime) || !finite(endTime)) return null;
  if (!Array.isArray(samples) || !Array.isArray(timeDeltas)) return null;
  if (samples.length !== timeDeltas.length || !timeDeltas.every(finite)) return null;
  const nodes: Profile['nodes'] = [];
  const parent = new Map<number, number>();
  for (const n of value.nodes) {
    if (!isObject(n) || !finite(n.id)) return null;
    const frame = isObject(n.callFrame) ? n.callFrame : {};
    nodes.push({
      id: n.id,
      functionName: typeof frame.functionName === 'string' ? frame.functionName : '',
      url: typeof frame.url === 'string' ? frame.url : '',
      parent: null,
    });
    if (Array.isArray(n.children)) for (const c of n.children) if (finite(c)) parent.set(c, n.id);
  }
  const ids = new Set(nodes.map((n) => n.id));
  if (!samples.every((s) => finite(s) && ids.has(s))) return null;
  for (const n of nodes) n.parent = parent.get(n.id) ?? null;
  if (hasCycle(nodes)) return null;
  return { nodes, startTime, endTime, samples, timeDeltas: timeDeltas as number[] };
}

/**
 * Whether the parent links loop anywhere. A profile's nodes are a tree, so a
 * node that is its own ancestor means the file isn't one, and walking up from
 * it would never end.
 */
function hasCycle(nodes: Profile['nodes']): boolean {
  const parentOf = new Map(nodes.map((n) => [n.id, n.parent]));
  // Nodes known to reach the root without a loop.
  const rooted = new Set<number>();
  for (const n of nodes) {
    const path = new Set<number>();
    let id: number | null = n.id;
    while (id !== null && !rooted.has(id)) {
      if (path.has(id)) return true;
      path.add(id);
      id = parentOf.get(id) ?? null;
    }
    for (const seen of path) rooted.add(seen);
  }
  return false;
}

/** A run's log from its parsed JSON, or null when it isn't one. */
export function parseLog(value: unknown): LoadLog | null {
  if (!isObject(value) || !finite(value.before) || !finite(value.after)) return null;
  const events = Array.isArray(value.events)
    ? value.events.flatMap((e): HookEvent[] =>
        isObject(e) &&
        finite(e.t) &&
        (e.kind === 'resolve' || e.kind === 'load') &&
        typeof e.url === 'string'
          ? [{ t: e.t, kind: e.kind, url: e.url }]
          : [],
      )
    : [];
  const bytes: Record<string, number> = {};
  if (isObject(value.bytes)) {
    for (const [url, n] of Object.entries(value.bytes)) if (finite(n) && n >= 0) bytes[url] = n;
  }
  return { before: value.before, after: value.after, events, bytes };
}

/** A frame's or an event's file path, or null when it names no file. */
export function fileOf(url: string): string | null {
  if (url.startsWith('file:')) {
    try {
      return fileURLToPath(url);
    } catch {
      return null;
    }
  }
  return url.startsWith('/') ? url : null;
}

/**
 * The group a file is summed in: its package, the last `node_modules/`
 * segment's, or else its path from the app's checkout.
 */
export function groupOf(file: string, root: string): string {
  const parts = file.split('/');
  const at = parts.lastIndexOf('node_modules');
  if (at >= 0 && at + 1 < parts.length) {
    const name = parts[at + 1];
    return name.startsWith('@') && at + 2 < parts.length ? `${name}/${parts[at + 2]}` : name;
  }
  const relative = path.relative(root, file);
  return relative.startsWith('..') || path.isAbsolute(relative) ? file : relative;
}

/**
 * The µs each owner's samples took between the log's marks, by file;
 * `null` is the samples no module owns. `own` says whether a file is the
 * driver's own, skipped as a frame.
 */
export function ownSamples(
  profile: Profile,
  log: LoadLog,
  own: (file: string) => boolean,
): Map<string | null, number> {
  const byId = new Map(profile.nodes.map((n) => [n.id, n]));
  const events = log.events
    .filter((e) => {
      const file = fileOf(e.url);
      return e.t >= log.before && e.t <= log.after && file !== null && !own(file);
    })
    .sort((a, b) => a.t - b.t);
  const owners = new Map<string | null, number>();
  const frameOwner = new Map<number, string | null>();
  /**
   * The nearest file frame from a node up, cached by node. A loop, not
   * recursion: deep recursion in the profiled code makes a tree deeper than
   * the stack. parseProfile has refused a loop in the links, so it ends.
   */
  const fromFrames = (start: number): string | null => {
    const walked: number[] = [];
    let found: string | null = null;
    for (let id: number | null = start; id !== null;) {
      const cached = frameOwner.get(id);
      if (cached !== undefined) {
        found = cached;
        break;
      }
      walked.push(id);
      const node = byId.get(id);
      if (!node) break;
      const file = node.url.startsWith('node:') ? null : fileOf(node.url);
      if (file !== null && !own(file)) {
        found = file;
        break;
      }
      id = node.parent;
    }
    for (const id of walked) frameOwner.set(id, found);
    return found;
  };
  let t = profile.startTime;
  let next = 0;
  let current: string | null = null;
  for (let i = 0; i < profile.samples.length; i++) {
    t += profile.timeDeltas[i];
    const end = Math.min(
      i + 1 < profile.samples.length ? t + profile.timeDeltas[i + 1] : profile.endTime,
      log.after,
    );
    if (t < log.before || t >= log.after) continue;
    while (next < events.length && events[next].t <= t) current = fileOf(events[next++].url);
    const leaf = byId.get(profile.samples[i]);
    const owner =
      leaf && UNOWNED.has(leaf.functionName) && leaf.url === ''
        ? null
        : (fromFrames(profile.samples[i]) ?? current);
    owners.set(owner, (owners.get(owner) ?? 0) + Math.max(0, end - t));
  }
  return owners;
}

/**
 * One table from several runs: each group's median ms (a run without it
 * counting 0), the median unowned time and the median `import()`; files
 * and bytes from the first run's loads.
 */
export function importTable(
  runs: { profile: Profile; log: LoadLog }[],
  { root, own }: { root: string; own: (file: string) => boolean },
): ImportTable {
  if (runs.length === 0) return { rows: [], unowned: 0, loadMs: 0 };
  const perRun = runs.map(({ profile, log }) => {
    const groups = new Map<string, number>();
    let unowned = 0;
    for (const [file, us] of ownSamples(profile, log, own)) {
      if (file === null) unowned += us;
      else {
        const group = groupOf(file, root);
        groups.set(group, (groups.get(group) ?? 0) + us);
      }
    }
    return { groups, unowned };
  });
  const files = new Map<string, { files: number; bytes: number }>();
  const first = runs[0].log;
  const loaded = new Set(first.events.filter((e) => e.kind === 'load').map((e) => e.url));
  for (const url of loaded) {
    const file = fileOf(url);
    if (file === null) continue;
    const group = groupOf(file, root);
    const sum = files.get(group) ?? { files: 0, bytes: 0 };
    sum.files += 1;
    sum.bytes += first.bytes[url] ?? 0;
    files.set(group, sum);
  }
  const names = [...new Set(perRun.flatMap((r) => [...r.groups.keys()]))];
  const ms = (us: number) => Math.round(us) / 1000;
  const rows = names
    .map((name) => ({
      name,
      ms: ms(median(perRun.map((r) => r.groups.get(name) ?? 0))),
      files: files.get(name)?.files ?? 0,
      bytes: files.get(name)?.bytes ?? 0,
    }))
    .sort((a, b) => b.ms - a.ms || a.name.localeCompare(b.name));
  return {
    rows,
    unowned: ms(median(perRun.map((r) => r.unowned))),
    loadMs: ms(median(runs.map(({ log }) => Math.max(0, log.after - log.before)))),
  };
}
