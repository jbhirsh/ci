// Pairs shots into rows of visual review's table, by state across columns
// (`visual-review.columns`). The name is a leftover from committed baselines
// (ci#32, ci#33). Pure. Names come from a PR, so callers check any state they
// print.

import path from 'node:path';
import { must } from './must.ts';

/** A table column: label, basename patterns (first match wins) and picture width, if set. */
export type Column = {
  label: string;
  file: string[];
  width?: number;
};

/** A changed shot: before and after paths (null if new or removed), status and folder. */
export type Changed = {
  before: string | null;
  after: string | null;
  status: string;
  folder: string;
};

/** One state's row: cells by column label, and the folder when rows are per folder. */
export type Row = {
  state: string;
  folder?: string;
  cells: Record<string, Changed>;
};

/** The placeholder a column's pattern holds once. */
const STATE = '{state}';

/**
 * A pattern as an anchored regular expression capturing its state.
 */
function patternRegex(pattern: string) {
  const [head, tail] = pattern.split(STATE);
  const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`^${escape(must(head))}([^/]+)${escape(must(tail))}$`);
}

/**
 * The state a basename holds under a pattern, or null when it doesn't match.
 *
 * @param pattern a basename holding `{state}` once
 * @param name a basename
 */
export function stateOf(pattern: string, name: string) {
  const match = patternRegex(pattern).exec(name);
  return match ? must(match[1]) : null;
}

/**
 * A shot's column and state: the first column, and its first pattern, that matches.
 *
 * @param name a basename
 * @param columns
 */
export function columnOf(name: string, columns: readonly Column[]): { label: string; state: string } | null {
  for (const column of columns) {
    for (const pattern of column.file) {
      const state = stateOf(pattern, name);
      if (state !== null) return { label: column.label, state };
    }
  }
  return null;
}

// Pairs by basename. `{state}` patterns are anchored; lists try in order (fog's
// `-mobile-mobile-linux` before `-mobile-linux`). First matching column wins. Rows span folders, unless
// a (column, state) is in two folders.

/**
 * The changed shots as rows by state, in the order their first shot comes,
 * and the ones no column takes.
 */
export function pairBaselines(
  changed: readonly Changed[],
  columns: readonly Column[],
): { rows: Row[]; unpaired: Changed[] } {
  const byState: Map<string, { label: string; change: Changed }[]> = new Map();
  const unpaired: Changed[] = [];
  for (const change of changed) {
    const found = columnOf(path.posix.basename((change.after ?? change.before) as string), columns);
    if (!found) {
      unpaired.push(change);
      continue;
    }
    const cells = byState.get(found.state) ?? [];
    // Two of one folder's names on one (column, state): the first keeps the cell.
    if (cells.some((c) => c.label === found.label && c.change.folder === change.folder)) {
      unpaired.push(change);
      continue;
    }
    cells.push({ label: found.label, change });
    byState.set(found.state, cells);
  }
  /** @param cells in the columns' order */
  const cellsOf = (cells: { label: string; change: Changed }[]) =>
    Object.fromEntries(
      columns.flatMap((c) => cells.filter((cell) => cell.label === c.label)).map((cell) => [cell.label, cell.change]),
    );
  const rows: Row[] = [];
  for (const [state, cells] of byState) {
    const labels = cells.map((c) => c.label);
    if (new Set(labels).size === labels.length) {
      rows.push({ state, cells: cellsOf(cells) });
      continue;
    }
    // One (column, state) in two folders: a row per folder.
    const folders = [...new Set(cells.map((c) => c.change.folder))];
    for (const folder of folders) {
      rows.push({ state, folder, cells: cellsOf(cells.filter((c) => c.change.folder === folder)) });
    }
  }
  return { rows, unpaired };
}

const validLabel = (label: unknown): label is string =>
  typeof label === 'string' && /^[^|\n\r<>`]+$/.test(label) && label.trim() === label;

/** A basename with `{state}` in it once. */
const isStateFile = (f: unknown) =>
  typeof f === 'string' && f.split('{state}').length === 2 && !f.includes('/') && f.toLowerCase().endsWith('.png');

function parseColumn(raw: unknown, before: Column[], fail: (why: string) => never): Column {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    fail('must list { label, file } columns');
  }
  const c = raw as Record<string, unknown>;
  const unknown = Object.keys(c).filter((k) => !['label', 'file', 'width'].includes(k));
  if (unknown.length > 0) fail(`has an unknown key: ${unknown.join(', ')}`);
  // A label heads a Markdown table's column.
  if (!validLabel(c.label)) fail('labels must be text, with no | < > ` or line break');
  const label = c.label as string;
  if (before.some((o) => o.label === label)) fail(`repeats the label ${label}`);
  const files = typeof c.file === 'string' ? [c.file] : c.file;
  if (!Array.isArray(files) || files.length === 0 || !files.every(isStateFile)) {
    fail(`${label}'s file must be a .png basename holding {state} once, or a list of them`);
  }
  if (c.width !== undefined && !(Number.isInteger(c.width) && Number(c.width) > 0)) {
    fail(`${label}'s width must be a whole number of pixels`);
  }
  return { label, file: files as string[], ...(c.width === undefined ? {} : { width: c.width as number }) };
}

/**
 * A `columns` setting, checked: undefined when absent. `key` names it in
 * errors (visual-review.columns).
 */
export function parseColumns(value: unknown, key: string): Column[] | undefined {
  if (value === undefined) return undefined;
  const fail = (why: string): never => {
    throw new Error(`.github/ci.json: ${key} ${why}`);
  };
  if (!Array.isArray(value) || value.length === 0) fail('must list { label, file } columns');
  const out: Column[] = [];
  for (const raw of value as unknown[]) out.push(parseColumn(raw, out, fail));
  return out;
}
