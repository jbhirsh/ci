// One GitHub issue per weekly-audit category, labelled `weekly-audit`, found by
// exact title, so renaming opens a new one. Findings rewrite or reopen it; a
// clean sweep closes it. The issue is the alert.
//
// audit/run.ts fails knip suppressions after syncing. `gh` needs issues write.

export const LABEL = 'weekly-audit';

/** GitHub refuses an issue body over 65,536 characters; this leaves room. */
export const MAX_BODY = 65_000;

export type Issue = { number: number; title: string; state: 'OPEN' | 'CLOSED' };

export type Action = 'create' | 'update' | 'reopen' | 'close' | 'none';

/** runs gh with `input` on stdin and returns its stdout */
export type Gh = (args: string[], input?: string) => string;

/** What to do with a category's issue: open, update or reopen it, or close it once clean. */
export function issueAction(existing: Pick<Issue, 'state'> | undefined, found: boolean): Action {
  if (found) {
    if (!existing) return 'create';
    return existing.state === 'OPEN' ? 'update' : 'reopen';
  }
  return existing?.state === 'OPEN' ? 'close' : 'none';
}

/** The issue body: the findings and their source. A too-long report is cut at a line, pointing to the run. */
export function issueBody(findings: string, runUrl: string, maxLength: number = MAX_BODY) {
  const footer = `\n\n---\n_Updated by the [weekly audit](${runUrl}). It closes this issue once a sweep finds nothing._\n`;
  const cut = `\n\n_Cut short: the full report is in [the run](${runUrl})._`;
  let text = findings.trim();
  if (text.length + footer.length > maxLength) {
    text = text.slice(0, Math.max(0, maxLength - footer.length - cut.length));
    const lastLine = text.lastIndexOf('\n');
    if (lastLine > 0) text = text.slice(0, lastLine);
    text += cut;
  }
  return text + footer;
}

/**
 * The issue labelled `weekly-audit` with exactly this title, open or closed
 * (the newest, should there be several).
 */
export function findIssue(gh: Gh, title: string): Issue | undefined {
  const issues: unknown = JSON.parse(
    gh(['issue', 'list', '--label', LABEL, '--state', 'all', '--limit', '100', '--json', 'number,title,state']),
  );
  if (!Array.isArray(issues)) throw new Error('gh issue list gave no list');
  return (issues as Issue[]).filter((issue) => issue.title === title).sort((a, b) => b.number - a.number)[0];
}

/**
 * Brings the category's issue in line with this sweep, and says what it did.
 */
export function sync(
  {
    title,
    findings,
    runUrl,
    date,
  }: {
    title: string;
    /** the report, empty for a clean sweep */
    findings: string;
    runUrl: string;
    date: string;
  },
  gh: Gh,
) {
  const existing = findIssue(gh, title);
  const action = issueAction(existing, findings.trim() !== '');
  const body = issueBody(findings, runUrl);
  switch (action) {
    case 'create':
      gh(['label', 'create', LABEL, '--force', '--color', 'C5DEF5', '--description', 'Found by the weekly audit']);
      // The body goes on stdin: a long report could pass the argument limit.
      gh(['issue', 'create', '--title', title, '--label', LABEL, '--body-file', '-'], body);
      break;
    case 'reopen':
      gh(['issue', 'reopen', String(existing?.number)]);
      gh(['issue', 'edit', String(existing?.number), '--body-file', '-'], body);
      break;
    case 'update':
      gh(['issue', 'edit', String(existing?.number), '--body-file', '-'], body);
      break;
    case 'close':
      gh([
        'issue',
        'close',
        String(existing?.number),
        '--reason',
        'completed',
        '--comment',
        `The ${date} weekly audit found nothing, so this is resolved: ${runUrl}`,
      ]);
      break;
    case 'none':
      break;
  }
  return `${title}: ${action}${existing ? ` (#${existing.number})` : ''}.`;
}
