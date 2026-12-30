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

/**
 * Parses a `Server-Timing` value, or several (repeated headers), into its
 * entries in header order.
 */
export function parseServerTiming(header: string | string[]): TimingEntry[] {
  const text = Array.isArray(header) ? header.join(',') : header;
  const entries: TimingEntry[] = [];
  let i = 0;
  const skipSpace = () => {
    while (i < text.length && (text[i] === ' ' || text[i] === '\t')) i += 1;
  };
  const token = () => {
    const from = i;
    while (i < text.length && TOKEN_CHAR.test(must(text[i]))) i += 1;
    return text.slice(from, i);
  };
  const quoted = (): string | null => {
    // At the opening quote. Returns the unescaped text, or null when it never closes.
    i += 1;
    let out = '';
    while (i < text.length) {
      const c = text[i];
      if (c === '"') {
        i += 1;
        return out;
      }
      if (c === '\\' && i + 1 < text.length) {
        out += text[i + 1];
        i += 2;
      } else {
        out += c;
        i += 1;
      }
    }
    return null;
  };
  // Past whatever is left of a broken entry: to the next comma outside quotes.
  const skipEntry = () => {
    while (i < text.length && text[i] !== ',') {
      if (text[i] === '"') quoted();
      else i += 1;
    }
  };

  while (i < text.length) {
    skipSpace();
    if (text[i] === ',') {
      i += 1;
      continue;
    }
    const name = token();
    if (name === '') {
      skipEntry();
      continue;
    }
    const entry: TimingEntry = { name };
    const seen = new Set<string>();
    let broken = false;
    for (;;) {
      skipSpace();
      if (i >= text.length || text[i] === ',') break;
      if (text[i] !== ';') {
        broken = true;
        break;
      }
      i += 1;
      skipSpace();
      const param = token().toLowerCase();
      if (param === '') {
        broken = true;
        break;
      }
      skipSpace();
      let value = '';
      if (text[i] === '=') {
        i += 1;
        skipSpace();
        if (text[i] === '"') {
          const q = quoted();
          if (q === null) {
            broken = true;
            break;
          }
          value = q;
        } else {
          value = token();
        }
      }
      if (seen.has(param)) continue;
      seen.add(param);
      if (param === 'desc') entry.desc = value;
      else if ((NUMERIC as readonly string[]).includes(param)) {
        const n = amount(value);
        if (n !== undefined) entry[param as Numeric] = n;
      }
    }
    if (broken) {
      skipEntry();
      continue;
    }
    entries.push(entry);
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
