// The owner's Checklist boxes exist only while there is something for them to override. The check
// that needs one calls this: it adds the box, open, or takes it away. Agents never add or tick them.
//
// A new box also goes in OWNER_LABELS (visual-review/status.ts), so the push hook refuses an
// agent's tick. `unticked` there opens each on a new head. "Slow tests approved" opens only when
// its list changes, and a rebase that changes no picture keeps "Screens approved".

import { blanked, isBoxLine } from '../visual-review/status.ts';
import type { OwnerLabel } from '../visual-review/status.ts';
import { must } from './must.ts';

export type WantedBox = {
  label: OwnerLabel;
  /** whether there is something for the owner to override */
  wanted: boolean;
  /** text after the label, on a box added here */
  note?: string;
  /** a `<details>` fold listed under the box. When it changes, the box opens again. */
  fold?: readonly string[];
};

const NOTHING = 'Nothing to do.';

/** The lines a reader sees, matching `lines` one for one. */
function seen(lines: string[]) {
  return blanked(lines.join('\n')).split('\n');
}

/** The line that opens the Revisions pair, read as written: it is a comment. */
function isRevisions(written: string) {
  return /^<!--[ \t]*pr-changes:revisions[ \t]*-->/.test(written);
}

/** The next heading, or the Revisions pair the template puts under the Checklist. */
function endsSection(written: string, shown: string) {
  return /^ {0,3}##[ \t]/.test(shown) || isRevisions(written);
}

/** Where the Checklist's content starts and ends, or null when there is no Checklist. */
function checklist(lines: string[]): { from: number; to: number } | null {
  const shown = seen(lines);
  const heading = shown.findIndex((l) => /^ {0,3}##[ \t]+Checklist\b/i.test(l));
  if (heading === -1) return null;
  const next = lines.findIndex((l, i) => i > heading && endsSection(l, must(shown[i])));
  return { from: heading + 1, to: next === -1 ? lines.length : next };
}

/** The index after the last line with text before `to`. The heading is one, so it stops there. */
function textEnd(lines: string[], to: number) {
  let end = to;
  while (must(lines[end - 1]).trim() === '') end--;
  return end;
}

function add(lines: string[], line: string) {
  let at = checklist(lines);
  if (!at) {
    const before = lines.findIndex(isRevisions);
    const end = before === -1 ? lines.length : before;
    const gap = end > 0 && must(lines[end - 1]).trim() !== '' ? [''] : [];
    lines.splice(end, 0, ...gap, '## Checklist', ...(before === -1 ? [] : ['']));
    at = checklist(lines);
    // an unclosed comment above hides whatever follows it
    if (!at) return;
  }
  for (let i = at.to - 1; i >= at.from; i--) {
    if (must(lines[i]).trim() === NOTHING) {
      lines.splice(i, 1);
      at.to--;
    }
  }
  const last = textEnd(lines, at.to);
  const above = must(lines[last - 1]);
  const listed = /^\s*(?:[-*+]|\d+[.)])[ \t]/.test(above) || /^\s+\S/.test(above);
  lines.splice(last, 0, ...(listed ? [line] : ['', line]));
}

/** Writes "Nothing to do." in a Checklist left with no line a reader sees. */
function sayNothing(lines: string[]) {
  const at = checklist(lines);
  if (!at || seen(lines).slice(at.from, at.to).join('').trim() !== '') return;
  const last = textEnd(lines, at.to);
  lines.splice(last, at.to - last, '', NOTHING, ...(at.to < lines.length ? [''] : []));
}

const indent = (l: string) => l.length - l.trimStart().length;

/** Where the fold under the box at line `i` starts and ends, or null when it has none. */
function foldAt(lines: string[], i: number): { from: number; to: number } | null {
  let from = i + 1;
  while (from < lines.length && must(lines[from]).trim() === '') from++;
  if (from === lines.length || indent(must(lines[from])) <= indent(must(lines[i]))) return null;
  if (!must(lines[from]).trim().startsWith('<details>')) return null;
  const close = lines.findIndex((l, n) => n >= from && l.trim() === '</details>');
  return close === -1 ? null : { from, to: close + 1 };
}

/** The lines of the fold under `label`'s box, without their indent. */
export function foldUnder(body: string, label: OwnerLabel): string[] {
  const lines = body.split(/\r?\n/);
  const i = seen(lines).findIndex((l) => isBoxLine(l, label));
  const at = i === -1 ? null : foldAt(lines, i);
  if (!at) return [];
  const by = indent(must(lines[at.from]));
  return lines.slice(at.from, at.to).map((l) => l.slice(by));
}

const indented = (fold: readonly string[], by: number) => fold.map((l) => (l ? `${' '.repeat(by)}${l}` : l));

/** Puts `fold` under `label`'s box and opens it, when what it lists has changed. */
function refold(lines: string[], label: OwnerLabel, fold: readonly string[]) {
  if (foldUnder(lines.join('\n'), label).join('\n') === fold.join('\n')) return;
  const i = seen(lines).findIndex((l) => isBoxLine(l, label));
  const at = foldAt(lines, i);
  lines[i] = must(lines[i]).replace(/\[[xX]\]/, '[ ]');
  const under = ['', ...indented(fold, indent(lines[i]) + 2)];
  lines.splice(i + 1, at ? at.to - i - 1 : 0, ...under);
}

/** Takes out each box line of `label`, with its fold or the lines indented under it. */
function remove(lines: string[], label: OwnerLabel) {
  const shown = seen(lines);
  for (const i of [...lines.keys()].reverse()) {
    if (!isBoxLine(must(shown[i]), label)) continue;
    let end = foldAt(lines, i)?.to ?? i + 1;
    while (end < lines.length && must(lines[end]).trim() !== '' && indent(must(lines[end])) > indent(must(lines[i])))
      end++;
    lines.splice(i, end - i);
  }
  sayNothing(lines);
}

/** The lines with `label`'s box added. */
function withBox(lines: string[], { label, note, fold }: Omit<WantedBox, 'wanted'>): string[] {
  const next = [...lines];
  add(next, `- [ ] **You:** ${label}${note ? `: ${note}` : ''}`);
  // one that nobody could see would be added again on every review
  if (!seen(next).some((l) => isBoxLine(l, label))) return lines;
  if (fold) refold(next, label, fold);
  return next;
}

/**
 * The description with each box there when it is wanted and gone when it isn't. A box already
 * there keeps its tick and text, unless its `fold` changed. Returns `body` itself when nothing
 * changes.
 *
 * @param body
 * @param boxes
 */
export function syncBoxes(body: string, boxes: WantedBox[]): string {
  const eol = body.includes('\r\n') ? '\r\n' : '\n';
  const written = body.split(/\r?\n/);
  let lines = [...written];
  for (const { label, wanted, note, fold } of boxes) {
    const there = seen(lines).some((l) => isBoxLine(l, label));
    if (wanted && there && fold) refold(lines, label, fold);
    if (wanted === there) continue;
    if (wanted) lines = withBox(lines, { label, note, fold });
    else remove(lines, label);
  }
  // a body nothing changed keeps its own line ends, mixed ones included
  return lines.join('\n') === written.join('\n') ? body : lines.join(eol);
}
