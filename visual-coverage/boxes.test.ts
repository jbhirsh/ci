// The owner's boxes in a PR description are read by four patterns (status.ts's
// Screens approved and owner-box patterns, gate.ts's New exceptions approved,
// gif-check.ts's No GIF needed). One battery of box shapes is held against each
// of them, so a pattern that reads a shape another refuses is found here.

import { describe, expect, it } from 'vitest';
import { approvalOf, tickedBoxes, unticked } from '../visual-review/status.ts';
import { exceptionsBoxOf } from './gate.ts';
import { waiverOf } from './gif-check.ts';

type State = 'ticked' | 'open' | 'absent';

const readers: { label: string; read: (body: string) => State }[] = [
  {
    label: 'Screens approved',
    read: (b) => {
      const s = approvalOf(b);
      return s === 'missing' ? 'absent' : s;
    },
  },
  {
    label: 'New exceptions approved',
    read: (b) => {
      const s = exceptionsBoxOf(b);
      return s === 'missing' ? 'absent' : s;
    },
  },
  { label: 'No GIF needed', read: (b) => waiverOf(b).state },
];

const shapes: [string, State][] = [
  ['- [x] L', 'ticked'],
  ['- [X] L', 'ticked'],
  ['- [ ] L', 'open'],
  ['* [x] L', 'ticked'],
  ['+ [x] L', 'ticked'],
  ['7. [x] L', 'ticked'],
  ['123. [x] L', 'ticked'],
  ['1) [x] L', 'ticked'],
  ['> - [x] L', 'ticked'],
  ['   - [x] L', 'ticked'],
  ['\t- [x] L', 'ticked'],
  ['-   [x]   L', 'ticked'],
  ['- [x] **You:** L', 'ticked'],
  ['- [x] **you:** L', 'ticked'],
  ['- [x] _You:_ L', 'ticked'],
  ['- [x] You: L', 'ticked'],
  ['- [x] **L**', 'ticked'],
  ['- [x] L: reason', 'ticked'],
  ['- [x] l', 'ticked'],
  ['text - [x] L', 'absent'],
  ['-[x] L', 'absent'],
  ['- [x]L', 'absent'],
  ['- [] L', 'absent'],
  ['- [y] L', 'absent'],
  ['- [xx] L', 'absent'],
  ['x. [x] L', 'absent'],
  ['- [x] Lish', 'absent'],
  ['- [x] other', 'absent'],
  ['<!-- - [x] L -->', 'absent'],
  ['```\n- [x] L\n```', 'absent'],
  ['<!-- never closed\n- [x] L', 'absent'],
  ['<!-- c -->\n- [x] L', 'ticked'],
];

for (const { label, read } of readers) {
  describe(`the "${label}" box`, () => {
    for (const [shape, want] of shapes) {
      it(`reads ${JSON.stringify(shape)} as ${want}`, () => {
        // "Lish" is the label with a letter after it: it must not read as the box
        const text = shape.replace(/\bL(?!ish)/g, label).replace('Lish', `${label}ish`);
        expect(read(text.replace(/- \[x\] l$/, `- [x] ${label.toLowerCase()}`))).toBe(want);
      });
    }
    // the waiver is one box: only the first is read
    it.skipIf(label === 'No GIF needed')('reads two boxes as ticked only when both are', () => {
      expect(read(`- [x] ${label}\n- [x] ${label}`)).toBe('ticked');
      expect(read(`- [x] ${label}\n- [ ] ${label}`)).not.toBe('ticked');
    });
  });
}

describe('the owner boxes together', () => {
  const labels = ['Screens approved', 'New exceptions approved', 'No GIF needed'];
  it('counts and opens each of them, and no other box', () => {
    for (const label of labels) {
      expect(tickedBoxes(`- [x] **You:** ${label}`)).toBe(1);
      expect(unticked(`- [x] **You:** ${label}`)).toBe(`- [ ] **You:** ${label}`);
      expect(tickedBoxes(`- [x] ${label}ish`)).toBe(0);
      expect(tickedBoxes(`text - [x] ${label}`)).toBe(0);
      expect(tickedBoxes(`- [x] **You:** ${label.toLowerCase()}`)).toBe(1);
      expect(tickedBoxes(`10. [X] ${label}`)).toBe(1);
      expect(tickedBoxes(`> * [x] ${label}`)).toBe(1);
      expect(tickedBoxes(`-[x] ${label}`)).toBe(0);
      expect(tickedBoxes(`- [x]${label}`)).toBe(0);
      expect(tickedBoxes(`- [xx] ${label}`)).toBe(0);
      expect(tickedBoxes(`x. [x] ${label}`)).toBe(0);
    }
    expect(tickedBoxes('- [x] Screens review: link')).toBe(0);
    expect(tickedBoxes('- [x] **You:** Something else')).toBe(0);
  });
});
