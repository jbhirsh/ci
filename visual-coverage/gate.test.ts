import { describe, expect, it } from 'vitest';
import { coverageGate, exceptionsBoxOf } from './gate.ts';

const none = { needs: [], missing: [] };
const noDelta = { handwritten: [], exceptions: [] };

describe('exceptionsBoxOf', () => {
  it('reads missing, open and ticked', () => {
    expect(exceptionsBoxOf('')).toBe('missing');
    expect(exceptionsBoxOf(null)).toBe('missing');
    expect(exceptionsBoxOf('- [ ] **You:** New exceptions approved')).toBe('open');
    expect(exceptionsBoxOf('- [x] **You:** New exceptions approved: ok')).toBe('ticked');
    expect(exceptionsBoxOf('1. [X] new exceptions approved')).toBe('ticked');
  });
  it('ignores a box in a comment or a code fence, and needs all boxes ticked', () => {
    expect(exceptionsBoxOf('<!-- - [x] New exceptions approved -->')).toBe('missing');
    expect(exceptionsBoxOf('```\n- [x] New exceptions approved\n```')).toBe('missing');
    expect(exceptionsBoxOf('- [x] New exceptions approved\n- [ ] New exceptions approved')).toBe(
      'open',
    );
  });
  it('is not fooled by another box', () => {
    expect(exceptionsBoxOf('- [x] Screens approved')).toBe('missing');
    expect(exceptionsBoxOf('- [x] New exceptions approvedish')).toBe('missing');
  });
});

describe('coverageGate, how many it counts', () => {
  const one = { handwritten: ['a'], exceptions: [] };
  const two = { handwritten: ['a'], exceptions: ['/b'] };
  it('says 1 exception and 2 exceptions, whichever box state asks', () => {
    expect(coverageGate(none, one, 'missing')?.blocked).toMatch(/^1 new exception: add/);
    expect(coverageGate(none, two, 'missing')?.blocked).toMatch(/^2 new exceptions: add/);
    expect(coverageGate(none, one, 'open')?.blocked).toMatch(/^1 new exception: tick/);
    expect(coverageGate(none, two, 'open')?.blocked).toMatch(/^2 new exceptions: tick/);
  });
});

describe('coverageGate', () => {
  it('needs nothing for a PR that adds nothing', () => {
    expect(coverageGate(none, noDelta, 'missing')).toBeUndefined();
  });
  it('blocks a feature with no GIF, and says what', () => {
    const g = coverageGate(
      { needs: ['new: /x'], missing: ['the PR adds or changes no GIF scenario'] },
      noDelta,
      'missing',
    );
    expect(g?.blocked).toBe('new: /x has no GIF (the PR adds or changes no GIF scenario)');
    expect(g?.what).toBe('GIF in place');
  });
  it('lets a feature with its GIF through, still marked as looked at', () => {
    const g = coverageGate({ needs: ['new: /x'], missing: [] }, noDelta, 'missing');
    expect(g?.blocked).toBeNull();
    expect(g?.hash).toMatch(/^[0-9a-f]{8}$/);
  });
  it('blocks new exceptions until the box is ticked', () => {
    const d = { handwritten: ['a'], exceptions: ['/b'] };
    expect(coverageGate(none, d, 'missing')?.blocked).toBe(
      '2 new exceptions: add the "New exceptions approved" box to the Checklist',
    );
    expect(coverageGate(none, { handwritten: ['a'], exceptions: [] }, 'open')?.blocked).toBe(
      '1 new exception: tick "New exceptions approved" once you\'ve looked',
    );
    expect(coverageGate(none, d, 'ticked')?.blocked).toBeNull();
    expect(coverageGate(none, d, 'ticked')?.what).toBe('New exceptions approved');
  });
  it('says both when both are wrong, and names both in the success line', () => {
    const g = coverageGate(
      { needs: ['new: /x'], missing: ['m'] },
      { handwritten: [], exceptions: ['/b'] },
      'open',
    );
    expect(g?.blocked).toContain('has no GIF');
    expect(g?.blocked).toContain('1 new exception:');
    expect(
      coverageGate({ needs: ['n'], missing: [] }, { handwritten: [], exceptions: ['/b'] }, 'ticked')
        ?.what,
    ).toBe('GIF in place, new exceptions approved');
  });
  it('gives the same hash for the same needs and another for different ones', () => {
    const a = coverageGate({ needs: ['n'], missing: [] }, noDelta, 'missing');
    expect(coverageGate({ needs: ['n'], missing: ['x'] }, noDelta, 'open')?.hash).toBe(a?.hash);
    expect(coverageGate({ needs: ['m'], missing: [] }, noDelta, 'missing')?.hash).not.toBe(a?.hash);
  });
});
