// A companion (manifest.ts): a `.github/ci.json` key a synced file needs. Set only when adding the
// file, never overwriting. The ci.json is outside input: nothing here throws but addCompanions, on
// non-objects.

import { isDeepStrictEqual } from 'node:util';
import { importFromApp, SETTINGS_FILE } from '../lib/app.ts';
import { holds, lineDiff } from './plan.ts';
import type { Companion } from './manifest.ts';
import { must } from '../lib/must.ts';

/**
 * An object in the text: its closing brace, where its last member ends (null if none), members by
 * key.
 */
export type ObjectAt = {
  close: number;
  lastEnd: number | null;
  members: Map<string, ObjectAt | null>;
};

/**
 * Reads a JSON value at `at`, recording object parts; null for non-objects. Only given text
 * JSON.parse accepts.
 */
function readValue(text: string, at: { i: number }): ObjectAt | null {
  skip(text, at);
  const char = text[at.i];
  if (char === '{') return readObject(text, at);
  if (char === '[') {
    at.i++;
    // An empty array is read as one element that is nothing, then the bracket.
    for (;;) {
      readValue(text, at);
      skip(text, at);
      if (text[at.i++] === ']') return null;
    }
  }
  if (char === '"') {
    readString(text, at);
    return null;
  }
  // A number or literal ends inside its object, so this needs no end-of-text bound.
  while (!/[\s,\]}]/.test(must(text[at.i]))) at.i++;
  return null;
}

/**
 * @param text
 * @param at on the opening quote
 */
function readString(text: string, at: { i: number }) {
  const start = at.i;
  at.i++;
  while (text[at.i] !== '"') at.i += text[at.i] === '\\' ? 2 : 1;
  at.i++;
  return JSON.parse(text.slice(start, at.i)) as string;
}

/**
 * @param text
 * @param at on the opening brace
 */
function readObject(text: string, at: { i: number }): ObjectAt {
  at.i++;
  const members: Map<string, ObjectAt | null> = new Map();
  let lastEnd: number | null = null;
  skip(text, at);
  if (text[at.i] === '}') return { close: at.i++, lastEnd, members };
  for (;;) {
    skip(text, at);
    const key = readString(text, at);
    skip(text, at);
    at.i++; // the colon
    const value = readValue(text, at);
    // A repeated key: JSON.parse keeps the last, and so does this.
    members.set(key, value);
    lastEnd = at.i;
    skip(text, at);
    if (text[at.i] === '}') return { close: at.i++, lastEnd, members };
    at.i++; // the comma
  }
}

function skip(text: string, at: { i: number }) {
  while (/\s/.test(must(text[at.i]))) at.i++;
}

/**
 * The indentation of the line `offset` is on.
 */
function indentAt(text: string, offset: number) {
  const lineStart = text.lastIndexOf('\n', offset - 1) + 1;
  // Always matches, if only nothing, at the start.
  return (/[ \t]*/.exec(text.slice(lineStart)) as RegExpExecArray)[0];
}

/**
 * A value as JSON, expanded with `step` per level, its first line unindented.
 *
 * @param value
 * @param indent the indentation of the line it starts on
 * @param step
 */
const serialize = (value: unknown, indent: string, step: string) =>
  JSON.stringify(value, null, step).replace(/\n/g, `\n${indent}`);

/** The deepest object on the key's path that the text holds, and how far down it is. */
function deepestOn(text: string, key: string[]) {
  let object = readValue(text, { i: 0 }) as ObjectAt;
  let depth = 0;
  while (depth < key.length - 1) {
    const found = object.members.get(must(key[depth]));
    if (found === undefined) break;
    if (found === null) {
      // Never written over: a key on the way holds something else.
      throw new Error(
        `${SETTINGS_FILE}: "${key.slice(0, depth + 1).join('.')}" is not an object, so "${key.join('.')}" can't be set`,
      );
    }
    object = found;
    depth++;
  }
  return { object, depth };
}

/** `text` with `key` added at the deepest object it holds. */
function addKey(text: string, key: string[], value: unknown): string {
  const { object, depth } = deepestOn(text, key);
  let member: unknown = value;
  for (const segment of key.slice(depth + 1).reverse()) member = { [segment]: member };
  const name = JSON.stringify(key[depth]);
  const closeIndent = indentAt(text, object.close);
  if (object.lastEnd === null) {
    // An empty object: its members go one level in from its closing brace.
    const step = '  ';
    const inner = `${closeIndent}${step}`;
    const at = text.lastIndexOf('{', object.close);
    return (
      `${text.slice(0, at + 1)}\n${inner}${name}: ${serialize(member, inner, step)}\n` +
      `${closeIndent}${text.slice(object.close)}`
    );
  }
  const inner = indentAt(text, object.lastEnd);
  const step = inner.startsWith(closeIndent) && inner !== closeIndent ? inner.slice(closeIndent.length) : '  ';
  const oneLine = !text.slice(object.lastEnd, object.close).includes('\n');
  const insert = oneLine
    ? `, ${name}: ${JSON.stringify(member)}`
    : `,\n${inner}${name}: ${serialize(member, inner, step)}`;
  return `${text.slice(0, object.lastEnd)}${insert}${text.slice(object.lastEnd)}`;
}

/**
 * The app's settings text with the companions' keys added that it lacks; the
 * rest of its text is unchanged. An app with no ci.json is given '' and gets
 * a new file.
 *
 * @param text the app's `.github/ci.json`, or ''
 * @param companions
 */
export function addCompanions(text: string, companions: Companion[]): string {
  // addCompanions edits the text in place, not re-serialising, which would expand one-line arrays.
  // formatSettings runs the app's Prettier. settingsProblems guards the PR: the app's value plus
  // these keys, no line lost but for a comma.
  let out = text.trim() === '' ? '{}\n' : text;
  for (const { key, value } of companions) {
    const parsed: unknown = JSON.parse(out);
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
      throw new Error(`${SETTINGS_FILE} must hold an object`);
    }
    if (holds(parsed as Record<string, unknown>, key)) continue;
    out = addKey(out, key, value);
  }
  return out;
}

/**
 * The settings text as the app's own Prettier and config write it.
 *
 * @param text
 * @param root the app's checkout, with its packages installed
 */
export async function formatSettings(text: string, root: string): Promise<string> {
  // Prettier resolves as CommonJS, so plain Node gives its functions only on `default`.
  const module = (await importFromApp('prettier', root)) as { default?: unknown };
  const prettier = (module.default ?? module) as typeof import('prettier');
  const filepath = `${root}/${SETTINGS_FILE}`;
  const options = (await prettier.resolveConfig(filepath)) ?? {};
  return prettier.format(text, { ...options, filepath });
}

/**
 * Whether a JSON text parses to an object, and to which.
 */
function objectOf(text: string): Record<string, unknown> | null {
  try {
    const value: unknown = JSON.parse(text.trim() === '' ? '{}' : text);
    // `null` is an object to typeof, and is the null this returns for it.
    return typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown> | null) : null;
  } catch {
    return null;
  }
}

/** `old` with the companions' keys added, or why one can't be. */
function withCompanions(old: Record<string, unknown>, companions: Companion[]): Record<string, unknown> | string {
  const expected: Record<string, unknown> = structuredClone(old);
  for (const { key, value } of companions) {
    if (holds(expected, key)) continue;
    let at: Record<string, unknown> = expected;
    for (const segment of key.slice(0, -1)) {
      if (!Object.hasOwn(at, segment)) at[segment] = {};
      const next = at[segment];
      if (typeof next !== 'object' || next === null || Array.isArray(next)) {
        return `${SETTINGS_FILE}: "${segment}" is not an object, so "${key.join('.')}" can't be set`;
      }
      at = next as Record<string, unknown>;
    }
    at[key.at(-1) as string] = value;
  }
  return expected;
}

/** Lines the sync PR removes or rewrites, but for a comma added. */
function rewrittenLines(before: string, after: string): string[] {
  const { removed, added } = lineDiff(before, after);
  const gained = new Set(added);
  if (before.trim() === '') return [];
  return removed
    .filter((line) => !gained.has(`${line},`))
    .map((line) => `${SETTINGS_FILE} in the sync PR removes or rewrites the line ${JSON.stringify(line)}`);
}

/**
 * Why `after` isn't `before` plus exactly these keys, or []. Never throws.
 *
 * @param before the app's `.github/ci.json` ('' when it has none)
 * @param after what the sync PR holds
 * @param companions
 */
export function settingsProblems(before: string, after: string, companions: Companion[]): string[] {
  const old = objectOf(before);
  const now = objectOf(after);
  if (!old) return [`${SETTINGS_FILE} in the app is not a JSON object`];
  if (!now) return [`${SETTINGS_FILE} in the sync PR is not a JSON object`];
  const expected = withCompanions(old, companions);
  if (typeof expected === 'string') return [expected];
  const problems: string[] = [];
  if (!isDeepStrictEqual(now, expected)) {
    problems.push(
      `${SETTINGS_FILE} in the sync PR changes more than the companion keys (${companions.map(({ key }) => key.join('.')).join(', ')})`,
    );
  }
  problems.push(...rewrittenLines(before, after));
  return problems;
}
