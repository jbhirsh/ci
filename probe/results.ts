// The probe's results file, the one format every driver writes (web/, node/) and job-summary reads:
// `Results` and `Measurement` below. parseResults reads any JSON, never throws and keeps only valid
// rows. timingRows turns a response's `Server-Timing` into rows, so drivers can't drift.

import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import type { TimingEntry } from './server-timing.ts';
import { must } from '../lib/must.ts';

export type Start = 'cold' | 'warm';

/**
 * The phase of the row for when a page first painted content. Its `cold`
 * is the page's first visit, not a response's cold flag. So it never says
 * a cold start was seen.
 */
export const PAINT = 'first-contentful-paint';

// `label` is the entry's `desc`. `atMs` counts from the handler's start, `requestStartMs` and
// `responseStartMs` from the request's. `spanMs` is a repeated field's wall clock, where `ms` sums
// its calls. Numbers are finite, at least 0.
export interface Measurement {
  name: string;
  phase: string;
  start: Start;
  ms: number;
  label?: string;
  calls?: number;
  slowestMs?: number;
  atMs?: number;
  spanMs?: number;
  requestStartMs?: number;
  responseStartMs?: number;
}

export interface Results {
  version: 1;
  driver: string;
  target: string;
  environment: string;
  measurements: Measurement[];
  notes: string[];
}

/** The optional numbers a row may carry, in the order they're written. */
const NUMBERS = ['calls', 'slowestMs', 'atMs', 'spanMs', 'requestStartMs', 'responseStartMs'] as const;

// Number.isFinite is false for anything that is not a number.
const amount = (value: unknown): value is number => Number.isFinite(value) && (value as number) >= 0;

const label = (value: unknown): value is string => typeof value === 'string' && value !== '';

/**
 * A row, or null when it isn't a valid one. Its optional values that aren't
 * valid are dropped.
 */
function measurement(value: unknown): Measurement | null {
  // Anything but an object (null, an array, a string) has no name, so fails below.
  const row = (value ?? {}) as Record<string, unknown>;
  if (!label(row.name) || !label(row.phase) || !amount(row.ms)) return null;
  if (row.start !== 'cold' && row.start !== 'warm') return null;
  const out: Measurement = { name: row.name, phase: row.phase, start: row.start, ms: row.ms };
  if (typeof row.label === 'string') out.label = row.label;
  for (const key of NUMBERS) {
    const n = row[key];
    if (amount(n)) out[key] = n;
  }
  return out;
}

/**
 * The rows one response gives `name`: one per `Server-Timing` entry with a
 * `dur`, in header order. A `field.<path>` entry keeps its `desc`, `calls`,
 * `slowest` and `span`; any entry its `start`. An entry with no `dur` (the
 * cold flag) gives none.
 */
export function timingRows(name: string, entries: TimingEntry[], start: Start): Measurement[] {
  return entries.flatMap((entry) => {
    if (entry.dur === undefined) return [];
    const row: Measurement = { name, phase: entry.name, start, ms: entry.dur };
    if (entry.desc !== undefined) row.label = entry.desc;
    if (entry.calls !== undefined) row.calls = entry.calls;
    if (entry.slowest !== undefined) row.slowestMs = entry.slowest;
    if (entry.start !== undefined) row.atMs = entry.start;
    if (entry.span !== undefined) row.spanMs = entry.span;
    return [row];
  });
}

/** Reads parsed results JSON: whatever isn't valid is left out. */
export function parseResults(value: unknown): Results {
  // Anything but an object (null, an array, a string) has none of these fields.
  const doc = (value ?? {}) as Record<string, unknown>;
  const text = (v: unknown) => (typeof v === 'string' ? v : '');
  return {
    version: 1,
    driver: text(doc.driver),
    target: text(doc.target),
    environment: text(doc.environment),
    measurements: Array.isArray(doc.measurements)
      ? doc.measurements.map(measurement).filter((row) => row !== null)
      : [],
    notes: Array.isArray(doc.notes) ? doc.notes.filter((n) => typeof n === 'string') : [],
  };
}

/** The results as the file holds them. */
export function formatResults(results: Results): string {
  return `${JSON.stringify(results, null, 2)}\n`;
}

/** Writes the results file, making its folder. */
export function writeResults(file: string, results: Results): void {
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, formatResults(results));
}

/**
 * The middle value, or the mean of the middle two, of at least one value.
 */
export function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? must(sorted[mid]) : (must(sorted[mid - 1]) + must(sorted[mid])) / 2;
}

/** One request's phase, cold and warm. */
export interface Aggregate {
  name: string;
  phase: string;
  label: string | undefined;
  /** The first cold row's ms, or null when none. */
  cold: number | null;
  /** The warm rows' median, or null when none. */
  warm: number | null;
  /** How many warm rows. */
  warmCount: number;
}

/**
 * Each request's phases, cold and warm, in the order each was first seen
 * (`Server-Timing` order).
 */
export function aggregate(measurements: Measurement[]): Aggregate[] {
  const byKey = new Map<string, { row: Aggregate; warm: number[] }>();
  for (const m of measurements) {
    const key = JSON.stringify([m.name, m.phase]);
    let entry = byKey.get(key);
    if (!entry) {
      entry = {
        row: { name: m.name, phase: m.phase, label: m.label, cold: null, warm: null, warmCount: 0 },
        warm: [],
      };
      byKey.set(key, entry);
    }
    if (m.start === 'cold') entry.row.cold ??= m.ms;
    else entry.warm.push(m.ms);
    entry.row.label ??= m.label;
  }
  return [...byKey.values()].map(({ row, warm }) => ({
    ...row,
    warm: warm.length > 0 ? median(warm) : null,
    warmCount: warm.length,
  }));
}
