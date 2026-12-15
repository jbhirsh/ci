// Puts the two things Claude leaves wrong in the scheduled fixer's PR
// description into the shape Description Check wants (ci#310):
//
//   - The Plan heading with nothing but its comment under it. The template says a single
//     change deletes the heading and the table but keeps the comment; the
//     heading alone fails the check, so it goes. A Plan with anything else
//     under it stays, for the check to judge.
//   - A goal that has text but doesn't say its issue. The audit's PR has none, which the
//     check takes as a sentence ("no issue"), so one is added.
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

/**
 * The description with the Plan heading removed when nothing but a comment is
 * under it, and the goal given its "no issue" bullet when it has text that
 * names no issue.
 *
 * @param body a PR description, its title line already taken off
 */
export function shaped(body: string): string {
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
  if (goal !== -1) {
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
