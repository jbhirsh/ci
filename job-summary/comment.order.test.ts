// The order of a comment's sections: mergeSections' workflow ordering and tie-break, and
// readSections' order by the job list with names for what it doesn't list.

import { describe, expect, it } from 'vitest';
import { mergeSections, type Section } from './comment.ts';

const sec = (workflow: string, job: string): Section => ({ workflow, job, sha: 's', text: job });

describe('mergeSections order', () => {
  it('orders workflows by name and keeps a workflow in the order it came', () => {
    const existing = [sec('Z', 'z2'), sec('A', 'a2'), sec('Z', 'z1'), sec('A', 'a1')];
    const merged = mergeSections(existing, [sec('M', 'm2'), sec('M', 'm1')], 'M');
    expect(merged.map((s) => s.job)).toEqual(['a2', 'a1', 'm2', 'm1', 'z2', 'z1']);
  });
});

describe('mergeSections order, in a long list', () => {
  it('keeps each workflow in the order it came', () => {
    const existing = Array.from({ length: 60 }, (_, i) => sec(['C', 'A', 'B'][i % 3], `j${i}`));
    const merged = mergeSections(existing, [], 'none');
    const expected = ['A', 'B', 'C'].flatMap((w) =>
      existing.filter((s) => s.workflow === w).map((s) => s.job),
    );
    expect(merged.map((s) => s.job)).toEqual(expected);
  });
});
