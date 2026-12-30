// Reads a `Server-Timing` header (W3C; RFC 9110 lists). Shared, pure, never throws. Bad entries skip to
// the next unquoted comma. Repeated parameters keep first. The apps send `dur`, `desc`, `calls`,
// `slowest`, `start` and `span` (BoardGames' api/_lib/timing.ts).

/** One `Server-Timing` entry. */
import { must } from '../lib/must.ts';

export interface TimingEntry {
  name: string;
  dur?: number;
  desc?: string;
  calls?: number;
  slowest?: number;
  start?: number;
  span?: number;
}

/** RFC 9110's token characters. */
const TOKEN_CHAR = /[!#$%&'*+.^_`|~0-9A-Za-z-]/;
/** A plain decimal number, with an exponent if any: no sign, hex or Infinity. */
const NUMBER = /^(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/;
// A number not finite and at least 0 is dropped, so no row is negative or NaN. An entry with no
// `dur` (the `cold` flag) still counts: hasEntry finds it.
const NUMERIC = ['dur', 'calls', 'slowest', 'start', 'span'] as const;
type Numeric = (typeof NUMERIC)[number];

/** A parameter's value as a number of at least 0 (NUMBER holds no sign), or undefined. */
function amount(value: string): number | undefined {
  if (!NUMBER.test(value)) return undefined;
  const n = Number(value);
  return Number.isFinite(n) ? n : undefined;
}

/** A header being read: its text, and how far in. */
type Cursor = { text: string; i: number };

function skipSpace(at: Cursor) {
  while (at.i < at.text.length && (at.text[at.i] === ' ' || at.text[at.i] === '\t')) at.i += 1;
}

function token(at: Cursor) {
  const from = at.i;
  while (at.i < at.text.length && TOKEN_CHAR.test(must(at.text[at.i]))) at.i += 1;
  return at.text.slice(from, at.i);
}

/** At the opening quote. Returns the unescaped text, or null when it never closes. */
function quoted(at: Cursor): string | null {
  const { text } = at;
  at.i += 1;
  let out = '';
  while (at.i < text.length) {
    const c = text[at.i];
    if (c === '"') {
      at.i += 1;
      return out;
    }
    if (c === '\\' && at.i + 1 < text.length) {
      out += text[at.i + 1];
      at.i += 2;
    } else {
      out += c;
      at.i += 1;
    }
  }
  return null;
}

/** Past whatever is left of a broken entry: to the next comma outside quotes. */
function skipEntry(at: Cursor) {
  while (at.i < at.text.length && at.text[at.i] !== ',') {
    if (at.text[at.i] === '"') quoted(at);
    else at.i += 1;
  }
}

/** One `; name=value`, from its `;`: null when broken. */
function param(at: Cursor): { name: string; value: string } | null {
  if (at.text[at.i] !== ';') return null;
  at.i += 1;
  skipSpace(at);
  const name = token(at).toLowerCase();
  if (name === '') return null;
  skipSpace(at);
  if (at.text[at.i] !== '=') return { name, value: '' };
  at.i += 1;
  skipSpace(at);
  const value = at.text[at.i] === '"' ? quoted(at) : token(at);
  return value === null ? null : { name, value };
}

function setParam(entry: TimingEntry, name: string, value: string) {
  if (name === 'desc') entry.desc = value;
  else if ((NUMERIC as readonly string[]).includes(name)) {
    const n = amount(value);
    if (n !== undefined) entry[name as Numeric] = n;
  }
}

/** Reads the entry's parameters into it, up to the next comma; false when one is broken. */
function params(at: Cursor, entry: TimingEntry): boolean {
  const seen = new Set<string>();
  for (;;) {
    skipSpace(at);
    if (at.i >= at.text.length || at.text[at.i] === ',') return true;
    const read = param(at);
    if (!read) return false;
    if (seen.has(read.name)) continue;
    seen.add(read.name);
    setParam(entry, read.name, read.value);
  }
}

/**
 * Parses a `Server-Timing` value, or several (repeated headers), into its
 * entries in header order.
 */
export function parseServerTiming(header: string | string[]): TimingEntry[] {
  const at: Cursor = { text: Array.isArray(header) ? header.join(',') : header, i: 0 };
  const entries: TimingEntry[] = [];
  while (at.i < at.text.length) {
    skipSpace(at);
    if (at.text[at.i] === ',') {
      at.i += 1;
      continue;
    }
    const name = token(at);
    if (name === '') {
      skipEntry(at);
      continue;
    }
    const entry: TimingEntry = { name };
    if (params(at, entry)) entries.push(entry);
    else skipEntry(at);
  }
  return entries;
}

/**
 * Whether the header names an entry `name` (the app's cold flag), wherever
 * it sits.
 */
export function hasEntry(entries: TimingEntry[], name: string): boolean {
  return entries.some((entry) => entry.name === name);
}

/** Writes entries as a `Server-Timing` value, as an app would send them. */
export function formatServerTiming(entries: TimingEntry[]): string {
  return entries
    .map((entry) => {
      let out = entry.name;
      if (entry.dur !== undefined) out += `;dur=${entry.dur}`;
      if (entry.desc !== undefined) out += `;desc="${entry.desc.replace(/["\\]/g, '\\$&')}"`;
      if (entry.calls !== undefined) out += `;calls=${entry.calls}`;
      if (entry.slowest !== undefined) out += `;slowest=${entry.slowest}`;
      if (entry.start !== undefined) out += `;start=${entry.start}`;
      if (entry.span !== undefined) out += `;span=${entry.span}`;
      return out;
    })
    .join(', ');
}
