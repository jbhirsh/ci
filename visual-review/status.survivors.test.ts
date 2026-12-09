import { describe, expect, it } from 'vitest';
import { approvalOf, unticked } from './status.ts';

describe('approvalOf: what makes a line the Screens approved box', () => {
  it('reads a numbered item of any number of digits, and spaces of any number', () => {
    expect(approvalOf('1. [x] Screens approved')).toBe('ticked');
    expect(approvalOf('12. [x] Screens approved')).toBe('ticked');
    expect(approvalOf('- [x] Screens approved')).toBe('ticked');
    expect(approvalOf('-   [x]   Screens approved')).toBe('ticked');
    expect(approvalOf('- [x] **You:**   Screens approved')).toBe('ticked');
    expect(approvalOf('- [x] **You:** Screens approved')).toBe('ticked');
    expect(approvalOf('- [ ] **You:** Screens approved')).toBe('open');
  });

  it('reads a box only when its line starts with the list marker', () => {
    expect(approvalOf('text - [x] Screens approved')).toBe('missing');
    expect(approvalOf('a\n- [x] Screens approved')).toBe('ticked');
    expect(approvalOf('x 1. [x] Screens approved')).toBe('missing');
  });

  it('wants a space between the box and its words, and between the marker and the box', () => {
    expect(approvalOf('-[x] Screens approved')).toBe('missing');
    expect(approvalOf('- [x]Screens approved')).toBe('missing');
  });
});

describe('approvalOf: what hides a box', () => {
  it('hides a box in a comment of several lines, line by line, and keeps the lines after it', () => {
    const body = '<!--\nadvice\n- [x] Screens approved\n-->\n- [ ] Screens approved';
    expect(approvalOf(body)).toBe('open');
    expect(approvalOf('<!--\n- [x] Screens approved\n-->')).toBe('missing');
  });

  it('hides everything after a comment that is never closed, but not what comes before it', () => {
    expect(approvalOf('- [x] Screens approved\n<!-- never closed\n- [ ] Screens approved')).toBe(
      'ticked',
    );
    expect(approvalOf('<!-- never closed\n- [x] Screens approved')).toBe('missing');
  });

  it('keeps the position of a box after a multi-line comment, so unticking writes in the right place', () => {
    const body = '<!--\nadvice\n-->\n- [x] Screens approved';
    expect(unticked(body)).toBe('<!--\nadvice\n-->\n- [ ] Screens approved');
    const fenced = '```\n- [x] Screens approved\n```\n- [x] Screens approved';
    expect(unticked(fenced)).toBe('```\n- [x] Screens approved\n```\n- [ ] Screens approved');
  });
});
