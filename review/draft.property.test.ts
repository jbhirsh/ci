import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { REVIEW_LABEL, skipsReview } from './draft.ts';

describe('skipsReview, for any event the payload can carry', () => {
  it('follows the draft state for every action but labeled', () => {
    fc.assert(
      fc.property(
        fc.string().filter((a) => a !== 'labeled'),
        fc.boolean(),
        fc.string(),
        (action, draft, label) => {
          expect(skipsReview(action, draft, label)).toBe(draft);
        },
      ),
    );
  });
  it('depends only on the label for a labeled event', () => {
    fc.assert(
      fc.property(fc.boolean(), fc.string(), (draft, label) => {
        expect(skipsReview('labeled', draft, label)).toBe(label !== REVIEW_LABEL);
      }),
    );
  });
});
