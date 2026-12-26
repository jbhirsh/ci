// The owner's "Slow tests approved" box. It is in a PR's Checklist only while the PR excuses a
// slow test. The excused tests are folded under it. The tick holds until that list changes.

import { foldUnder, syncBoxes } from '../lib/owner-box.ts';
import { approvalOf } from '../visual-review/status.ts';
import type { Exception } from './exceptions.ts';

export const LABEL = 'Slow tests approved';

/** Text of a test's name or reason that can't close the fold, open a comment or start code. */
function plain(text: string) {
  return text.replace(/[<>`]/g, '').replace(/\s+/g, ' ');
}

/** The fold under the box. */
export function fold(exceptions: readonly Exception[]): string[] {
  const count = exceptions.length === 1 ? '1 new slow test' : `${exceptions.length} new slow tests`;
  return [
    `<details><summary>${count}</summary>`,
    '',
    ...exceptions.map((e) => `- \`${plain(e.name)}\`: ${plain(e.reason)}`),
    '',
    '</details>',
  ];
}

/** The description with the box as `exceptions` asks. */
export function withBox(body: string, exceptions: readonly Exception[]) {
  return syncBoxes(body, [{ label: LABEL, wanted: exceptions.length > 0, fold: fold(exceptions) }]);
}

/** What keeps a description from passing with these exceptions. */
export function boxProblems(body: string, exceptions: readonly Exception[]): string[] {
  if (exceptions.length === 0) return [];
  const approval = approvalOf(body, LABEL);
  if (approval === 'missing') {
    return [
      `This PR excuses a slow test, so its Checklist needs the owner's "${LABEL}" box. The PR changes run adds it.`,
    ];
  }
  if (foldUnder(body, LABEL).join('\n') !== fold(exceptions).join('\n')) {
    return [`The tests listed under "${LABEL}" aren't the ones this PR excuses. The PR changes run rewrites the list.`];
  }
  return approval === 'ticked' ? [] : [`The owner hasn't ticked "${LABEL}". Only the owner ticks it.`];
}
