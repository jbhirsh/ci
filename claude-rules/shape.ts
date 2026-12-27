/**
 * Shape checks for the two texts the feature path produces: an issue body and the Plan comment.
 * Each returns what is wrong, as plain sentences that say how to fix it; an empty list is a pass.
 * The rules (`FEATURES.md`, steps 1 and 7, and `.github/ISSUE_TEMPLATE/feature.md`) are the source.
 * Headings are matched as whole lines, trailing spaces allowed.
 */

const PLAN_HEADINGS = ['In short', 'How it works', 'Decided', 'What could break', 'Rollout'];

const lines = (text: string) => text.split('\n').map((l) => l.trimEnd());

/** The lines under a heading that starts `prefix`, up to the next `## ` heading. */
function under(all: string[], prefix: string): string[] | null {
  const at = all.findIndex((l) => l.startsWith(prefix));
  if (at < 0) return null;
  const rest = all.slice(at + 1);
  const next = rest.findIndex((l) => l.startsWith('## '));
  return next < 0 ? rest : rest.slice(0, next);
}

/** The first `## ` heading of a text. */
const firstSection = (all: string[]) => all.find((l) => l.startsWith('## '));

export function issueProblems(body: string): string[] {
  const all = lines(body);
  const out: string[] = [];
  if (!/^## (?:Goal|Problem)$/.test(firstSection(all) ?? '')) {
    out.push('Step 1 · Ticket: the first section must be "## Goal" (feature) or "## Problem" (bug).');
  }
  if (!all.includes('## Acceptance criteria') || !all.some((l) => l.startsWith('- [ ] ') || l.startsWith('- [x] '))) {
    out.push('Step 1 · Ticket: add "## Acceptance criteria" as a checkbox list ("- [ ] …").');
  }
  return out;
}

export function planProblems(comment: string): string[] {
  const all = lines(comment);
  const out: string[] = [];
  if (!all.includes('# Plan (current)')) {
    out.push('Step 7 · Plan comment: it must be titled "# Plan (current)".');
  }
  if (!all.some((l) => l.startsWith('**Status:**'))) {
    out.push('Step 7 · Plan comment: add a "**Status:**" line under the title.');
  }
  for (const h of PLAN_HEADINGS) {
    if (!all.includes(`## ${h}`)) out.push(`Step 7 · Plan comment: add the "## ${h}" section.`);
  }
  if (all.includes('## In short') && firstSection(all) !== '## In short') {
    out.push('Step 7 · Plan comment: "## In short" must come first, before any other section.');
  }
  const rev = under(all, '## Revisions');
  if (rev === null) {
    out.push('Step 7 · Plan comment: add the "## Revisions" section.');
    return out;
  }
  const data = rev.filter((l) => l.startsWith('|')).slice(2);
  if (data.length === 0) {
    out.push('Step 7 · Plan comment: Revisions needs its rows, including the review row.');
    return out;
  }
  if (!data.some((l) => /review/i.test(l))) {
    out.push('Step 4 · Plan review: add the review row to Revisions (even "review: no findings").');
  }
  for (const row of data) {
    const first = (row.split('|')[1] ?? '').trim();
    if (/^\d+[.)]/.test(first)) {
      out.push(`Step 7 · Plan comment: Revisions rows have no numbers: "${first}".`);
    }
  }
  return out;
}
