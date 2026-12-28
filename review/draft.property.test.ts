import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { REVIEW_LABEL, skipReason } from './draft.ts';
import type { Reviewed } from './history.ts';

const event = fc.record({ action: fc.string(), draft: fc.boolean(), label: fc.string(), attempt: fc.integer() });
const history = fc.constantFrom<Reviewed>('passed', 'failed', 'none');

describe('skipReason, for any event the payload can carry', () => {
  it('depends only on the label for a labeled event', async () => {
    await fc.assert(
      fc.property(event, history, (e, h) => {
        const got = skipReason({ ...e, action: 'labeled', attempt: 1 }, () => h);
        expect(got === null).toBe(e.label === REVIEW_LABEL);
      }),
    );
  });
  it('never calls a commit reviewed unless its review passed', async () => {
    await fc.assert(
      fc.property(event, fc.constantFrom<Reviewed>('failed', 'none'), (e, h) => {
        expect(skipReason(e, () => h)).not.toBe('reviewed');
      }),
    );
  });
});
