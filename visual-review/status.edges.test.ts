import { describe, expect, it } from 'vitest';
import {
  approvalOf,
  MAX_DESCRIPTION,
  mark,
  readMark,
  status,
  tickedBoxes,
  unticked,
} from './status.ts';

const pull = { bot: false, autoMerge: false, approval: 'ticked' as const };

describe('readMark: the mark ends the description', () => {
  it('reads none when text follows it', () => {
    expect(readMark(`3 screens changed ${mark('abcdef12', 5)} and more`)).toBeNull();
    expect(readMark(`3 screens changed ${mark('abcdef12', 5)}`)).toEqual({
      hash: 'abcdef12',
      shown: 5,
    });
    expect(readMark(`${mark('abcdef12', 5)}\n`)).toBeNull();
  });
});

describe('a description of exactly the most a status holds', () => {
  it('is kept whole, and one character more is cut with an ellipsis', () => {
    const base = 'No screenshots:  failed'.length;
    const whole = status({
      result: { kind: 'job-failed', job: 'x'.repeat(MAX_DESCRIPTION - base) },
      pull,
      shown: 1,
    });
    expect(whole.description).toHaveLength(MAX_DESCRIPTION);
    expect(whole.description.endsWith('failed')).toBe(true);
    const over = status({
      result: { kind: 'job-failed', job: 'x'.repeat(MAX_DESCRIPTION - base + 1) },
      pull,
      shown: 1,
    });
    expect(over.description).toHaveLength(MAX_DESCRIPTION);
    expect(over.description.endsWith('…')).toBe(true);
  });
});

describe('the Screens approved box, hidden and open', () => {
  it('counts a box before a comment that is never closed, and hides the ones inside it', () => {
    expect(tickedBoxes('- [x] Screens approved\n<!-- never closed\n- [x] Screens approved')).toBe(
      1,
    );
    expect(approvalOf('before <!-- never closed - [x] Screens approved')).toBe('missing');
  });
  it('blanks a comment that spans lines without moving what follows it', () => {
    const body = '<!--\nfirst\nsecond\n-->\n- [x] Screens approved\n- [x] other';
    expect(unticked(body)).toBe('<!--\nfirst\nsecond\n-->\n- [ ] Screens approved\n- [x] other');
    expect(tickedBoxes(body)).toBe(1);
    const fenced = '```\n- [x] Screens approved\n```\n\n- [x] Screens approved';
    expect(unticked(fenced)).toBe('```\n- [x] Screens approved\n```\n\n- [ ] Screens approved');
  });
  it('leaves an open box as it is', () => {
    const body = '- [ ] Screens approved\n- [x] Screens approved\n- [ ] Screens approved';
    expect(unticked(body)).toBe(
      '- [ ] Screens approved\n- [ ] Screens approved\n- [ ] Screens approved',
    );
    expect(tickedBoxes(null)).toBe(0);
  });
});
