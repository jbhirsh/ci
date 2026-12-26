// The owner's Checklist boxes exist only while there is something for them to override. The check
// that needs one calls this: it adds the box, open, or takes it away. Agents never add or tick them.
//
// A new box also goes in OWNER_LABELS (visual-review/status.ts). That opens it again on a new
// head, and the push hook refuses an agent's tick.

import { blanked, isBoxLine } from '../visual-review/status.ts';
import type { OwnerLabel } from '../visual-review/status.ts';

export type WantedBox = {
  label: OwnerLabel;
  /** whether there is something for the owner to override */
  wanted: boolean;
  /** text after the label, on a box added here */
  note?: string;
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
  const next = lines.findIndex((l, i) => i > heading && endsSection(l, shown[i]));
  return { from: heading + 1, to: next === -1 ? lines.length : next };
}

/** The index after the last line with text before `to`. The heading is one, so it stops there. */
function textEnd(lines: string[], to: number) {
  let end = to;
  while (lines[end - 1].trim() === '') end--;
  return end;
}

function add(lines: string[], line: string) {
  let at = checklist(lines);
  if (!at) {
    const before = lines.findIndex(isRevisions);
    const end = before === -1 ? lines.length : before;
    const gap = end > 0 && lines[end - 1].trim() !== '' ? [''] : [];
    lines.splice(end, 0, ...gap, '## Checklist', ...(before === -1 ? [] : ['']));
    at = checklist(lines);
    // an unclosed comment above hides whatever follows it
    if (!at) return;
  }
  for (let i = at.to - 1; i >= at.from; i--) {
    if (lines[i].trim() === NOTHING) {
      lines.splice(i, 1);
      at.to--;
    }
  }
  const last = textEnd(lines, at.to);
  const above = lines[last - 1];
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

/** Takes out each box line of `label`, with the lines indented under it. */
function remove(lines: string[], label: OwnerLabel) {
  const indent = (l: string) => l.length - l.trimStart().length;
  const shown = seen(lines);
  for (const i of [...lines.keys()].reverse()) {
    if (!isBoxLine(shown[i], label)) continue;
    let end = i + 1;
    while (end < lines.length && lines[end].trim() !== '' && indent(lines[end]) > indent(lines[i])) end++;
    lines.splice(i, end - i);
  }
  sayNothing(lines);
}

/**
 * The description with each box there when it is wanted and gone when it isn't. A box already
 * there keeps its tick and its text. Returns `body` itself when nothing changes.
 *
 * @param body
 * @param boxes
 */
export function syncBoxes(body: string, boxes: WantedBox[]): string {
  const eol = body.includes('\r\n') ? '\r\n' : '\n';
  const written = body.split(/\r?\n/);
  let lines = [...written];
  for (const { label, wanted, note } of boxes) {
    const has = (l: string) => isBoxLine(l, label);
    const there = seen(lines).some(has);
    if (wanted === there) continue;
    if (wanted) {
      const next = [...lines];
      add(next, `- [ ] **You:** ${label}${note ? `: ${note}` : ''}`);
      // one that nobody could see would be added again on every review
      if (seen(next).some(has)) lines = next;
    } else {
      remove(lines, label);
    }
  }
  // a body nothing changed keeps its own line ends, mixed ones included
  return lines.join('\n') === written.join('\n') ? body : lines.join(eol);
}
