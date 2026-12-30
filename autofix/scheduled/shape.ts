// Reshapes the scheduled fixer's PR description for Description Check (ci#310),
// since nobody is there to fix it:
//
// - an empty Plan heading (only its comment) goes;
// - a goal naming no issue gets one;
// - a missing Example gets a line (ci#101).
//
// A prompt can't be relied on for this.

/** The check's pattern for a goal naming its issue (copied from pr-template/body.ts; shape.test.ts checks it). */
import { must } from '../../lib/must.ts';

const ISSUE =
  /\b(?:closes|part of)\s+\[?(?:(?:[\w.-]{1,100}\/[\w.-]{1,100})?#\d|https?:\/\/\S{1,200}\/issues\/\d)|\bno issues?\b/i;

/**
 * What a section shows: its text without the comments, an unclosed one hiding
 * the rest as it does for GitHub.
 */
function visible(text: string): string {
  let shown = '';
  let from = 0;
  for (;;) {
    const open = text.indexOf('<!--', from);
    if (open === -1) return (shown + text.slice(from)).trim();
    shown += text.slice(from, open);
    const close = text.indexOf('-->', open + 4);
    if (close === -1) return shown.trim();
    from = close + 3;
  }
}

/** What the goal says when the PR closes no issue. */
const NO_ISSUE = "- No issue: this is the weekly audit's own fix.";

/** A "No issue" bullet, which a PR that does have one mustn't also carry. */
const NO_ISSUE_BULLET = /^\s*[-*]\s*no issues?\b/i;

/**
 * Drops an empty Plan heading; adds a "no issue" goal bullet. With `tracking` (ci#360), says `Closes` or `Part of`.
 *
 * @param body a PR description, its title line already taken off
 * @param tracking the issue this PR follows, and whether merging clears it
 */
export function shaped(body: string, tracking?: { number: number; closes: boolean }): string {
  const lines = body.split('\n');
  const heading = (name: string) => lines.findIndex((l) => l.trimEnd() === `## ${name}`);
  const end = (from: number) => {
    const next = lines.findIndex((l, i) => i > from && /^## /.test(l));
    return next === -1 ? lines.length : next;
  };

  const plan = heading('Plan');
  if (plan !== -1 && visible(lines.slice(plan + 1, end(plan)).join('\n')) === '') {
    lines.splice(plan, 1);
  }

  const goal = Math.max(heading('Goal'), heading('Problem'));
  if (goal !== -1 && tracking) {
    const from = goal + 1;
    const kept = lines.slice(from, end(goal)).filter((l) => !NO_ISSUE_BULLET.test(l));
    lines.splice(from, end(goal) - from, ...kept);
    let last = end(goal);
    while (must(lines[last - 1]).trim() === '') last--;
    lines.splice(last, 0, `- ${tracking.closes ? 'Closes' : 'Part of'} #${tracking.number}.`);
  } else if (goal !== -1) {
    const to = end(goal);
    const said = visible(lines.slice(goal + 1, to).join('\n'));
    if (said !== '' && !ISSUE.test(said)) {
      let last = to;
      while (must(lines[last - 1]).trim() === '') last--;
      lines.splice(last, 0, NO_ISSUE);
    }
  }
  return lines.join('\n');
}

/** What the description says when the run wrote no Example. */
const NO_EXAMPLE = '**Example:** none given by the automated run; the change below shows the fix.';

/**
 * Adds a no-Example line above Changes when none shows (the template's commented sample doesn't count).
 *
 * @param body a PR description
 */
export function withExample(body: string): string {
  if (/^ {0,3}\*\*Example:?\*\*/m.test(visible(body))) return body;
  return body.replace(/^## Changes/m, `${NO_EXAMPLE}\n\n$&`);
}
