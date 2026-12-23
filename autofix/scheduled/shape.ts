// Puts the things Claude leaves wrong in the scheduled fixer's PR
// description into the shape Description Check wants (ci#310):
//
//   - The Plan heading with nothing but its comment under it. The template says a single
//     change deletes the heading and the table but keeps the comment; the
//     heading alone fails the check, so it goes. A Plan with anything else
//     under it stays, for the check to judge.
//   - A goal that has text but doesn't say its issue. The audit's PR has none, which the
//     check takes as a sentence ("no issue"), so one is added.
//   - No Example (ci#101), which the check asks of every PR: a line saying
//     the run gave none is added.
//
// Both are done here, not by the prompt, as a model's reading of the
// template can't be relied on and the PR is opened with nobody to fix it.

/**
 * What the check takes as the goal naming its issue (pr-template/body.ts's own
 * pattern, which its own file doesn't export; shape.test.ts runs the check on a shaped description).
 */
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
 * The description with the Plan heading removed when nothing but a comment is
 * under it, and the goal given its "no issue" bullet when it has text that
 * names no issue. With `tracking` (the audit's issue, ci#360), the goal names
 * that issue instead: `Closes` when the fix clears it, else `Part of`.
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
    while (lines[last - 1].trim() === '') last--;
    lines.splice(last, 0, `- ${tracking.closes ? 'Closes' : 'Part of'} #${tracking.number}.`);
  } else if (goal !== -1) {
    const to = end(goal);
    const said = visible(lines.slice(goal + 1, to).join('\n'));
    if (said !== '' && !ISSUE.test(said)) {
      let last = to;
      while (lines[last - 1].trim() === '') last--;
      lines.splice(last, 0, NO_ISSUE);
    }
  }
  return lines.join('\n');
}

/** What the description says when the run wrote no Example. */
const NO_EXAMPLE = '**Example:** none given by the automated run; the change below shows the fix.';

/**
 * The description with a line saying there is no Example, above Changes, when
 * it shows none (the template's own sample is in a comment, so doesn't count).
 *
 * @param body a PR description
 */
export function withExample(body: string): string {
  if (/^ {0,3}\*\*Example:?\*\*/m.test(visible(body))) return body;
  return body.replace(/^## Changes/m, `${NO_EXAMPLE}\n\n$&`);
}
