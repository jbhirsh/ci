import { describe, expect, it } from 'vitest';
import { issueProblems, planProblems } from './shape.ts';

const goodIssue = '## Goal\n\nMake X.\n\n## Acceptance criteria\n\n- [ ] It works.\n';
const rows = '| What changed | Why | Who |\n|---|---|---|\n| **Review** | review: no findings | Agent |';
const plan = (over: { revisions?: string; omit?: string; title?: string; status?: string } = {}) =>
  [
    over.title ?? '# Plan (current)',
    over.status ?? '**Status:** approved',
    ...['In short', 'How it works', 'Decided', 'What could break', 'Rollout']
      .filter((h) => h !== over.omit)
      .map((h) => `## ${h}`),
    '## Revisions (newest first)',
    over.revisions ?? rows,
  ].join('\n');

describe('issueProblems', () => {
  it('passes a Goal issue, a Problem issue and a checked box', () => {
    expect(issueProblems(goodIssue)).toEqual([]);
    expect(issueProblems(goodIssue.replace('Goal', 'Problem'))).toEqual([]);
    expect(issueProblems(goodIssue.replace('- [ ]', '- [x]'))).toEqual([]);
  });
  it('allows spaces after a heading', () => {
    expect(issueProblems(goodIssue.replace('## Goal', '## Goal  '))).toEqual([]);
  });
  it('wants a whole-line Goal or Problem heading', () => {
    expect(issueProblems(goodIssue.replace('## Goal', '## Plan'))).toHaveLength(1);
    expect(issueProblems(goodIssue.replace('## Goal', 'x## Goal'))).toHaveLength(1);
    expect(issueProblems(goodIssue.replace('## Goal', '## x ## Goal'))).toHaveLength(1);
    expect(issueProblems(goodIssue.replace('## Goal', '## Goals'))).toHaveLength(1);
  });
  it('wants Goal or Problem before any other section', () => {
    expect(issueProblems(`## Notes\n\nx\n\n${goodIssue}`)).toEqual([
      expect.stringContaining('the first section must be "## Goal"'),
    ]);
    expect(issueProblems(`A line first.\n\n${goodIssue}`)).toEqual([]);
  });
  it('wants the criteria heading and a checkbox under it', () => {
    expect(issueProblems(goodIssue.replace('Acceptance criteria', 'Criteria'))).toHaveLength(1);
    expect(issueProblems(goodIssue.replace('- [ ] ', '- '))).toHaveLength(1);
    expect(issueProblems(goodIssue.replace('- [ ] It works.', '- [ ]'))).toHaveLength(1);
    expect(issueProblems('x')).toHaveLength(2);
  });
});

describe('planProblems', () => {
  it('wants In short before any other section, and says only that it is missing when it is', () => {
    const late = plan({ omit: 'In short' }).replace('## Decided', '## In short\n## Decided');
    expect(planProblems(late)).toEqual([expect.stringContaining('"## In short" must come first')]);
    expect(planProblems(plan({ omit: 'In short' }))).toEqual([expect.stringContaining('add the "## In short"')]);
  });
  it('passes a well-formed plan, and one whose Revisions is last or followed by a section', () => {
    expect(planProblems(plan())).toEqual([]);
    expect(planProblems(plan() + '\n## Later\n| a | b |')).toEqual([]);
  });
  it('names each missing heading, and the title and status', () => {
    expect(planProblems(plan({ omit: 'Decided' }))).toEqual(['Step 7 · Plan comment: add the "## Decided" section.']);
    expect(planProblems(plan({ title: '# Plan' }))).toEqual([
      'Step 7 · Plan comment: it must be titled "# Plan (current)".',
    ]);
    expect(planProblems(plan({ status: 'Status: approved' }))).toEqual([
      'Step 7 · Plan comment: add a "**Status:**" line under the title.',
    ]);
    expect(planProblems(plan({ title: 'x# Plan (current)' }))).toHaveLength(1);
  });
  it('wants a Revisions section, with rows under its header', () => {
    expect(planProblems(plan().replace('## Revisions (newest first)', '## Notes'))).toEqual([
      'Step 7 · Plan comment: add the "## Revisions" section.',
    ]);
    expect(planProblems(plan({ revisions: '| a | b |\n|---|---|' }))).toEqual([
      'Step 7 · Plan comment: Revisions needs its rows, including the review row.',
    ]);
    expect(planProblems(plan({ revisions: 'no table' }))).toHaveLength(1);
  });
  it('wants a review row, in any case', () => {
    const head = '| a | b |\n|---|---|\n';
    expect(planProblems(plan({ revisions: head + '| **Added** | x |' }))).toEqual([
      'Step 4 · Plan review: add the review row to Revisions (even "review: no findings").',
    ]);
    expect(planProblems(plan({ revisions: head + '| **Added** | Review agent |' }))).toEqual([]);
    expect(planProblems(plan({ revisions: head + '| **Added** | REVIEW |' }))).toEqual([]);
  });
  it('finds a Revisions heading on the first line, and stops at a heading right under it', () => {
    const only = '## Revisions\n| a | b |\n|---|---|\n| review | x |';
    expect(planProblems(only).filter((p) => p.includes('"## Revisions" section'))).toEqual([]);
    const empty = '## Revisions\n## Later\n| a | b |\n|---|---|\n| review | x |';
    expect(planProblems(empty).filter((p) => p.includes('Revisions needs its rows'))).toHaveLength(1);
  });
  it('reads rows without a closing pipe, and only table lines', () => {
    const head = '| a | b\n|---|---\n';
    expect(planProblems(plan({ revisions: head + '| **Review** | x' }))).toEqual([]);
    expect(planProblems(plan({ revisions: 'one\ntwo\nthree' }))).toEqual([
      'Step 7 · Plan comment: Revisions needs its rows, including the review row.',
    ]);
  });
  it('reads the table only up to the next section', () => {
    const late = plan() + '\n## Later\n| review | x |';
    expect(planProblems(late.replace(rows, '| a | b |\n|---|---|\n| x | y |'))).toHaveLength(1);
  });
  it('refuses a numbered Revisions row, and only at the start of the first cell', () => {
    const head = '| a | b |\n|---|---|\n| **Review** | review |\n';
    expect(planProblems(plan({ revisions: head + '| 1. Added | x |' }))).toEqual([
      'Step 7 · Plan comment: Revisions rows have no numbers: "1. Added".',
    ]);
    expect(planProblems(plan({ revisions: head + '| 2) Added | x |' }))).toHaveLength(1);
    expect(planProblems(plan({ revisions: head + '| 12. Added | x |' }))).toHaveLength(1);
    expect(planProblems(plan({ revisions: head + '| Step 1. Added | x |' }))).toEqual([]);
    expect(planProblems(plan({ revisions: head + '| 1 Added | x |' }))).toEqual([]);
    expect(planProblems(plan({ revisions: head + '|' }))).toEqual([]);
  });
});
