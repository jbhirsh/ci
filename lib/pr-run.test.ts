import { describe, expect, it } from 'vitest';
import { dispatchedPr, isPrRun } from './pr-run.ts';

describe('dispatchedPr', () => {
  it('reads the PR from the title of a run started by hand', () => {
    expect(dispatchedPr({ event: 'workflow_dispatch', display_title: 'Visual shots · PR #12' })).toBe(12);
  });

  it.each([1, 10, 105])('reads number %i whole', (n) => {
    expect(dispatchedPr({ event: 'workflow_dispatch', display_title: `Visual shots · PR #${n}` })).toBe(n);
  });

  it.each([
    [{ event: 'push', display_title: 'Visual shots · PR #12' }],
    [{ event: 'workflow_dispatch', display_title: 'Visual shots' }],
    [{ event: 'workflow_dispatch', display_title: 'Visual shots · PR #12 again' }],
    [{ event: 'workflow_dispatch', display_title: 'Visual shots · PR #0' }],
    [{ event: 'workflow_dispatch', display_title: null }],
    [{ event: 'workflow_dispatch' }],
  ])('names none for %o', (run) => {
    expect(dispatchedPr(run)).toBeNull();
  });
});

describe('isPrRun', () => {
  it('takes a pull_request run and one started by hand for a PR', () => {
    expect(isPrRun({ event: 'pull_request' })).toBe(true);
    expect(isPrRun({ event: 'workflow_dispatch', display_title: 'Visual shots · PR #3' })).toBe(true);
    expect(isPrRun({ event: 'workflow_dispatch', display_title: 'Visual shots' })).toBe(false);
    expect(isPrRun({ event: 'push' })).toBe(false);
  });
});
