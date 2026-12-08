import { afterEach, describe, expect, it, vi } from 'vitest';
import { runAsScript } from '../lib/test-script.ts';
import { countThreads, counts, REVIEW_MARKER } from './threads.ts';

const thread = (author: Record<string, unknown> | null, body?: unknown) => ({
  isResolved: false,
  comments: { nodes: [{ author, ...(body === undefined ? {} : { body }) }] },
});

describe('counts, a bot that is not Claude’s', () => {
  it('counts github-actions[bot] only with the review marker, and no other bot at all', () => {
    const actions = { __typename: 'Bot', login: 'github-actions' };
    expect(counts(thread(actions, `x ${REVIEW_MARKER}`), 'me')).toBe(true);
    expect(counts(thread(actions, 'x'), 'me')).toBe(false);
    expect(counts(thread(actions), 'me')).toBe(false);
    expect(counts(thread(actions, 7), 'me')).toBe(false);
    const other = { __typename: 'Bot', login: 'dependabot' };
    expect(counts(thread(other, REVIEW_MARKER), 'me')).toBe(false);
    const person = { __typename: 'User', login: 'github-actions' };
    expect(counts(thread(person, REVIEW_MARKER), 'me')).toBe(false);
    expect(counts(thread({ __typename: 'User', login: 'me' }, 'x'), 'me')).toBe(true);
  });
});

describe('countThreads, a page that is cut short', () => {
  it('counts nothing of a page without threads, however much of it is missing', () => {
    for (const page of [
      null,
      7,
      {},
      { data: null },
      { data: {} },
      { data: { repository: null } },
      { data: { repository: {} } },
      { data: { repository: { pullRequest: null } } },
      { data: { repository: { pullRequest: {} } } },
      { data: { repository: { pullRequest: { reviewThreads: null } } } },
      { data: { repository: { pullRequest: { reviewThreads: { nodes: 'x' } } } } },
    ]) {
      expect(countThreads(page, 'me')).toBe(0);
    }
  });
});

describe('the command line', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.doUnmock('../lib/actions.ts');
  });

  it('counts the threads of the page on stdin for the owner it is given', async () => {
    const page = {
      data: {
        repository: {
          pullRequest: {
            reviewThreads: {
              nodes: [
                thread({ __typename: 'User', login: 'me' }),
                thread({ __typename: 'User', login: 'you' }),
              ],
            },
          },
        },
      },
    };
    vi.doMock('../lib/actions.ts', async (original) => ({
      ...(await original<typeof import('../lib/actions.ts')>()),
      readAll: async () => JSON.stringify(page),
    }));
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    const file = new URL('./threads.ts', import.meta.url).pathname;
    expect(await runAsScript(file, ['me'], {})).toBe(0);
    expect(log.mock.calls.map((c) => c[0])).toEqual([1]);
    log.mockClear();
    expect(await runAsScript(file, [], {})).toBe(0);
    expect(log.mock.calls.map((c) => c[0])).toEqual([0]);
  });
});
