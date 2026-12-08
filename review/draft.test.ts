import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { runAsScript, stepOutputs } from '../lib/test-script.ts';
import { REVIEW_LABEL, skipFromEnv, skipsReview } from './draft.ts';

describe('skipsReview', () => {
  it('skips every push and open of a draft', () => {
    for (const action of ['opened', 'reopened', 'synchronize']) {
      expect(skipsReview(action, true, '')).toBe(true);
    }
  });
  it('reviews a PR that is ready: opened, marked ready or pushed to', () => {
    for (const action of ['opened', 'reopened', 'ready_for_review', 'synchronize']) {
      expect(skipsReview(action, false, '')).toBe(false);
    }
  });
  it('reviews a draft when the claude-review label is added', () => {
    expect(skipsReview('labeled', true, REVIEW_LABEL)).toBe(false);
    expect(skipsReview('labeled', false, REVIEW_LABEL)).toBe(false);
  });
  it('skips any other label, draft or not', () => {
    expect(skipsReview('labeled', true, 'bug')).toBe(true);
    expect(skipsReview('labeled', false, 'claude-review:full')).toBe(true);
  });
  it('does not let a push to a labelled draft start a review', () => {
    expect(skipsReview('synchronize', true, REVIEW_LABEL)).toBe(true);
  });
});

describe('skipFromEnv', () => {
  it('reads a draft only from DRAFT being "true"', () => {
    expect(skipFromEnv({ EVENT_ACTION: 'synchronize', DRAFT: 'true' })).toBe(true);
    expect(skipFromEnv({ EVENT_ACTION: 'synchronize', DRAFT: 'false' })).toBe(false);
    expect(skipFromEnv({ EVENT_ACTION: 'synchronize', DRAFT: '' })).toBe(false);
    expect(skipFromEnv({ EVENT_ACTION: 'synchronize' })).toBe(false);
  });
  it('reads the label of a labeled event', () => {
    expect(skipFromEnv({ EVENT_ACTION: 'labeled', DRAFT: 'true', LABEL: 'claude-review' })).toBe(
      false,
    );
    expect(skipFromEnv({ EVENT_ACTION: 'labeled', DRAFT: 'false', LABEL: 'bug' })).toBe(true);
    expect(skipFromEnv({ EVENT_ACTION: 'labeled' })).toBe(true);
  });
  it('reviews a ready PR when the event is missing', () => {
    expect(skipFromEnv({})).toBe(false);
  });
});

describe('draft.ts as a script', () => {
  it('writes the skip output for the step’s environment', async () => {
    const file = fileURLToPath(new URL('./draft.ts', import.meta.url));
    const out = stepOutputs();
    await runAsScript(file, [], { GITHUB_OUTPUT: out.file, DRAFT: 'true', EVENT_ACTION: 'opened' });
    expect(out.read()).toEqual({ skip: 'true' });
    const live = stepOutputs();
    await runAsScript(file, [], {
      GITHUB_OUTPUT: live.file,
      DRAFT: 'false',
      EVENT_ACTION: 'opened',
    });
    expect(live.read()).toEqual({ skip: 'false' });
  });
});
