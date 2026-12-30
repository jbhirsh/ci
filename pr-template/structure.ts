// Shared PR template contents (ci#79), checked on master and app copies: ordered headings and
// marker pairs. No `No visible UI change` box or uncommented picture.

/**
 * The headings, in order, with their names: a bug fix says Problem and Solution for a feature's
 * Goal and Plan.
 */
import { must } from '../lib/must.ts';

export const HEADINGS = [['Goal', 'Problem'], ['Plan', 'Solution'], ['Changes'], ['Checklist'], ['Revisions']];

/** The marker pairs an empty template holds. */
export const PAIRS = ['describe:visual-review', 'pr-changes:change:1', 'pr-changes:revisions'];

/**
 * What is wrong with a template, in plain words; empty when nothing is.
 */
export function problems(template: string): string[] {
  const found: string[] = [];
  const seen = [...template.matchAll(/^## (.+)/gm)].map((m) => must(m[1]).trimEnd());
  // Revisions is optional: a PR has the section once it has a revision (ci#111: the changes tool writes it).
  const wanted = seen.includes('Revisions') ? HEADINGS : HEADINGS.slice(0, -1);
  if (seen.length !== wanted.length || !wanted.every((names, i) => names.includes(must(seen[i])))) {
    const want = HEADINGS.map((names) => names.join(' or ')).join(', ');
    found.push(
      `its "##" headings must be ${want} (Revisions optional) in that order, not ${seen.join(', ') || 'none'}`,
    );
  }
  if (/No visible UI change/i.test(template)) {
    found.push('it has a "No visible UI change" box: visual review decides, so drop it');
  }
  for (const key of PAIRS) {
    const pair = new RegExp(`<!-- ${key} -->\\s*<!-- /${key} -->`);
    if (!pair.test(template)) found.push(`it lacks the empty marker pair for ${key}`);
    // The tools write into the last pair: a second copy would take the table.
    if (template.split(`<!-- ${key} -->`).length > 2) {
      found.push(`it has more than one marker pair for ${key}`);
    }
  }
  if (/!\[[^\]]*\]\(|<img\b|<video\b/i.test(visibleText(template))) {
    found.push('it has a picture outside a comment');
  }
  return found;
}

/**
 * Drops HTML comments as GitHub does, an unclosed one hiding the rest. A scan, not a regex, so no
 * `<!--` survives.
 */
function withoutComments(text: string) {
  let out = '';
  let from = 0;
  for (;;) {
    const start = text.indexOf('<!--', from);
    if (start === -1) return out + text.slice(from);
    out += text.slice(from, start);
    const end = text.indexOf('-->', start + 4);
    if (end === -1) return out;
    from = end + 3;
  }
}

/**
 * What renders: comments and quoted tags don't count. Code goes first, as GitHub does, so a quoted
 * `<!--` can't hide the rest. An unclosed fence runs to the end.
 */
export function visibleText(body: string | undefined) {
  return withoutComments(
    (body ?? '')
      .replace(/```[\s\S]*?(```|$)/g, '')
      .replace(/~~~[\s\S]*?(~~~|$)/g, '')
      .replace(/`[^`]*`/g, ''),
  );
}
