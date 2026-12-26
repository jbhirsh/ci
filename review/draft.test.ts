import { fileURLToPath } from 'node:url';
import { describe, expect, it, vi } from 'vitest';
import type { Api } from '../lib/comment.ts';
import { runAsScript, stepOutputs } from '../lib/test-script.ts';
import { NOTES, REVIEW_LABEL, skipFromEnv, skipReason } from './draft.ts';
import type { Event } from './draft.ts';
import { RAN_TITLE, ranMessage } from './history.ts';
import type { Reviewed } from './history.ts';

const event = (over: Partial<Event>): Event => ({
  action: 'synchronize',
  draft: false,
  label: '',
  attempt: 1,
  ...over,
});
const is = (history: Reviewed) => () => history;

describe('skipReason', () => {
  it('skips every first run of a draft', () => {
    for (const action of ['opened', 'reopened', 'synchronize']) {
      expect(skipReason(event({ action, draft: true }), is('none'))).toBe('draft');
    }
  });
  it('reviews a re-run draft unless the commit already passed', () => {
    const again = event({ draft: true, attempt: 2 });
    expect(skipReason(again, is('none'))).toBeNull();
    expect(skipReason(again, is('failed'))).toBeNull();
    expect(skipReason(again, is('passed'))).toBe('reviewed');
  });
  it('reviews a re-run draft whose first event was another label', () => {
    expect(skipReason(event({ action: 'labeled', label: 'bug', draft: true, attempt: 2 }), is('none'))).toBeNull();
  });
  it('does not review again on ready or reopened what passed', () => {
    for (const action of ['ready_for_review', 'reopened']) {
      expect(skipReason(event({ action }), is('passed'))).toBe('reviewed');
      expect(skipReason(event({ action }), is('failed'))).toBeNull();
      expect(skipReason(event({ action }), is('none'))).toBeNull();
    }
  });
  it('reviews a push to a ready PR, and a re-run pressed on one', () => {
    expect(skipReason(event({ action: 'synchronize' }), is('passed'))).toBeNull();
    expect(skipReason(event({ action: 'opened' }), is('passed'))).toBeNull();
    expect(skipReason(event({ action: 'ready_for_review', attempt: 2 }), is('passed'))).toBeNull();
  });
  it('reviews for the claude-review label and no other', () => {
    for (const draft of [true, false]) {
      expect(skipReason(event({ action: 'labeled', draft, label: REVIEW_LABEL }), is('passed'))).toBeNull();
      expect(skipReason(event({ action: 'labeled', draft, label: 'bug' }), is('none'))).toBe('label');
    }
  });
});

const env = {
  EVENT_ACTION: 'ready_for_review',
  DRAFT: 'false',
  REPO: 'o/r',
  PR: '7',
  HEAD_SHA: 'abc',
  BASE_REF: 'main',
};
const passed: Api = (_method, route) =>
  route.includes('/commits/')
    ? {
        check_runs: [
          { id: 1, conclusion: 'success', app: { slug: 'github-actions' }, output: { annotations_count: 1 } },
        ],
      }
    : [{ title: RAN_TITLE, message: ranMessage(7, 'main') }];

describe('skipFromEnv', () => {
  it('reads the earlier reviews of the head', () => {
    expect(skipFromEnv(env, passed)).toBe('reviewed');
  });
  it('asks for that repository and commit, and reads the label', () => {
    const routes: string[] = [];
    skipFromEnv(env, (_method, route) => {
      routes.push(route);
      return { check_runs: [] };
    });
    expect(routes[0]).toContain('repos/o/r/commits/abc/check-runs');
    expect(skipFromEnv({ EVENT_ACTION: 'labeled', LABEL: REVIEW_LABEL }, passed)).toBeNull();
  });
  it('reviews when they cannot be read', () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    expect(
      skipFromEnv(env, () => {
        throw new Error('403');
      }),
    ).toBeNull();
    expect(log).toHaveBeenCalledWith(expect.stringContaining('403'));
    log.mockRestore();
  });
  it('reads the draft state, label and attempt', () => {
    const none: Api = () => ({ check_runs: [] });
    expect(skipFromEnv({ EVENT_ACTION: 'synchronize', DRAFT: 'true' }, none)).toBe('draft');
    expect(skipFromEnv({ EVENT_ACTION: 'synchronize', DRAFT: 'true', ATTEMPT: '2' }, none)).toBeNull();
    expect(skipFromEnv({ EVENT_ACTION: 'labeled', LABEL: 'bug' }, none)).toBe('label');
    expect(skipFromEnv({}, none)).toBeNull();
  });
});

describe('draft.ts as a script', () => {
  it('writes the skip and its note for the step’s environment', async () => {
    const file = fileURLToPath(new URL('./draft.ts', import.meta.url));
    const out = stepOutputs();
    await runAsScript(file, [], { GITHUB_OUTPUT: out.file, DRAFT: 'true', EVENT_ACTION: 'opened' });
    expect(out.read()).toEqual({ skip: 'true', why: NOTES.draft });
    const live = stepOutputs();
    await runAsScript(file, [], { GITHUB_OUTPUT: live.file, DRAFT: 'false', EVENT_ACTION: 'opened' });
    expect(live.read()).toEqual({ skip: 'false', why: '' });
  });
});
