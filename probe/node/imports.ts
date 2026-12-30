// Cold-start import costs from load.ts runs: V8 profile and hooks log into owner times. Pure:
// run.ts reads the files. parseProfile and parseLog read any JSON and never throw.
//
// Only samples between the log's marks around the entry's `import()` count, as the profile also
// holds Node's start-up. Both use µs on one clock, `process.hrtime`.

import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { median } from '../results.ts';
import { must } from '../../lib/must.ts';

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

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const finite = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

const textOf = (v: unknown): string => (typeof v === 'string' ? v : '');

/** A profile's nodes, and each child's parent; null when a node has no numeric id. */
function profileNodes(given: unknown[]) {
  const nodes: Profile['nodes'] = [];
  const parent = new Map<number, number>();
  for (const n of given) {
    if (!isObject(n) || !finite(n.id)) return null;
    const frame = isObject(n.callFrame) ? n.callFrame : {};
    nodes.push({
      id: n.id,
      functionName: textOf(frame.functionName),
      url: textOf(frame.url),
      parent: null,
    });
    if (Array.isArray(n.children)) for (const c of n.children) if (finite(c)) parent.set(c, n.id);
  }
  return { nodes, parent };
}

/**
 * A profile from parsed JSON, or null: nodes with numeric ids, one finite delta per sample, each
 * naming a node.
 */
export function parseProfile(value: unknown): Profile | null {
  if (!isObject(value) || !Array.isArray(value.nodes)) return null;
  const { startTime, endTime, samples, timeDeltas } = value;
  if (!finite(startTime) || !finite(endTime)) return null;
  if (!Array.isArray(samples) || !Array.isArray(timeDeltas)) return null;
  if (samples.length !== timeDeltas.length || !timeDeltas.every(finite)) return null;
  const read = profileNodes(value.nodes);
  if (!read) return null;
  const { nodes, parent } = read;
  const ids = new Set(nodes.map((n) => n.id));
  if (!samples.every((s): s is number => finite(s) && ids.has(s))) return null;
  for (const n of nodes) n.parent = parent.get(n.id) ?? null;
  if (hasCycle(nodes)) return null;
  return { nodes, startTime, endTime, samples, timeDeltas: timeDeltas };
}

/**
 * Whether parent links loop. A node that is its own ancestor isn't a profile, and walking up from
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
        isObject(e) && finite(e.t) && (e.kind === 'resolve' || e.kind === 'load') && typeof e.url === 'string'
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
      // A URL that names no file here (another host's) is none, as below.
    }
  }
  return url.startsWith('/') ? url : null;
}

/**
 * A file's group: its package (the last `node_modules/` segment's), else its app-relative path.
 */
export function groupOf(file: string, root: string): string {
  const parts = file.split('/');
  const at = parts.lastIndexOf('node_modules');
  if (at >= 0 && at + 1 < parts.length) {
    const name = must(parts[at + 1]);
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
export function ownSamples(profile: Profile, log: LoadLog, own: (file: string) => boolean): Map<string | null, number> {
  // A sample's owner is its nearest file frame (skipping `node:`, native and driver frames). With
  // none (ESM loading is mostly Node's loader), it is the file whose resolve or load last began. GC
  // and idle stay their own row.
  const byId = new Map(profile.nodes.map((n) => [n.id, n]));
  const events = log.events
    .filter((e) => {
      const file = fileOf(e.url);
      return e.t >= log.before && file !== null && !own(file);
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
      const file = fileOf(node.url);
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
    t += must(profile.timeDeltas[i]);
    const end = Math.min(
      i + 1 < profile.samples.length ? t + must(profile.timeDeltas[i + 1]) : profile.endTime,
      log.after,
    );
    if (t < log.before || t >= log.after) continue;
    while (next < events.length && must(events[next]).t <= t) current = fileOf(must(events[next++]).url);
    const leaf = byId.get(must(profile.samples[i]));
    const owner =
      leaf && UNOWNED.has(leaf.functionName) && leaf.url === ''
        ? null
        : (fromFrames(must(profile.samples[i])) ?? current);
    owners.set(owner, (owners.get(owner) ?? 0) + Math.max(0, end - t));
  }
  return owners;
}

/**
 * Merges runs: median ms per group (absent 0), unowned and `import()`; first run's files, bytes.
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
  const first = must(runs[0]).log;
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
