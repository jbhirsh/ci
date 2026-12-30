import { describe, expect, it } from 'vitest';
import { fakeFetch } from './fakeFetch.ts';
import { github } from './github.ts';
import { PART_LIMIT, SUMMARY_MARKER, diff, postSummary, pr, show, splitParts } from './tools.ts';
import type { Context } from './tools.ts';
import type { Json } from '../lib/test-json.ts';

/** A PR whose repository no test here reads. */
const ctx = (
  routes: Record<string, [number, unknown, string?]> = {},
  calls: { url: string; method?: string; body?: string }[] = [],
): Context => ({
  repoDir: '/nowhere',
  base: 'main',
  repo: 'o/r',
  pr: '7',
  headSha: 'a'.repeat(40),
  api: github('t', fakeFetch(routes, calls)),
});

describe('git tools', () => {
  it('splits at line ends by bytes, losing nothing', () => {
    const text = 'ab\n'.repeat(30_000);
    const parts = splitParts(text);
    expect(parts.join('')).toBe(text);
    expect(parts.every((p) => Buffer.byteLength(p) <= PART_LIMIT && p.endsWith('\n'))).toBe(true);
  });
  it('splits dense text by bytes, losing nothing', () => {
    // Four bytes a character, and one line longer than a part.
    const emoji = '😀'.repeat(PART_LIMIT);
    const split = splitParts(emoji);
    expect(split.join('')).toBe(emoji);
    expect(split.every((p) => Buffer.byteLength(p) <= PART_LIMIT)).toBe(true);
    expect(splitParts('')).toEqual(['']);
  });
});

describe('GitHub tools', () => {
  const comments = 'GET https://api.github.com/repos/o/r/issues/7/comments?per_page=100';
  const summary = {
    id: 3,
    body: `${SUMMARY_MARKER}\nold`,
    user: { login: 'github-actions[bot]' },
  };
  const legacy = {
    id: 2,
    body: `${SUMMARY_MARKER}\nfrom the action`,
    user: { login: 'claude[bot]' },
  };
  const forged = { id: 4, body: `${SUMMARY_MARKER}\nfake`, user: { login: 'someone' } };

  it('reads the PR and its earlier summary, ignoring look-alikes', async () => {
    const result = await pr(
      ctx({
        'GET https://api.github.com/repos/o/r/pulls/7': [
          200,
          { title: 'T', body: 'B', user: { login: 'u' }, head: { ref: 'b' } },
        ],
        'GET https://api.github.com/repos/o/r/pulls/7/comments?per_page=100': [
          200,
          [{ path: 'src/a.ts', line: 2, body: 'fix', user: { login: 'claude[bot]' } }],
        ],
        [comments]: [200, [summary, forged]],
      }),
    );
    const data = JSON.parse(result.text) as Json;
    expect(data).toMatchObject({ title: 'T', description: 'B', earlierSummary: summary.body });
    expect(data.reviewComments).toEqual([{ path: 'src/a.ts', line: 2, author: 'claude[bot]', body: 'fix' }]);
  });
  it('replaces the earlier summary, or posts one, always with the marker', async () => {
    const calls: { url: string; method?: string; body?: string }[] = [];
    const replaced = await postSummary(
      ctx(
        {
          [comments]: [200, [summary]],
          'PATCH https://api.github.com/repos/o/r/issues/comments/3': [200, {}],
        },
        calls,
      ),
      { body: 'new' },
    );
    expect(replaced.text).toContain('Replaced');
    expect((JSON.parse(calls.at(-1)?.body ?? '{}') as Json).body).toBe(`${SUMMARY_MARKER}\nnew`);
    const posted = await postSummary(
      ctx({
        [comments]: [200, [forged]],
        'POST https://api.github.com/repos/o/r/issues/7/comments': [201, { id: 9 }],
      }),
      { body: `${SUMMARY_MARKER}\nfirst` },
    );
    expect(posted.text).toBe('Posted the summary comment (9).');
    // claude-code-action's summary is claude[bot]'s, which the job's token
    // can't edit: it's read, and a new one posted.
    const fresh = await postSummary(
      ctx({
        [comments]: [200, [legacy]],
        'POST https://api.github.com/repos/o/r/issues/7/comments': [201, { id: 10 }],
      }),
      { body: 'x' },
    );
    expect(fresh.text).toBe('Posted the summary comment (10).');
    expect((await postSummary(ctx(), { body: ' ' })).isError).toBe(true);
  });
});

describe('git tools, on their edges', () => {
  it('refuses a path that is empty, has a NUL, starts with a dash or is not text', () => {
    for (const bad of ['', 'a\0b', '-x', 5, null]) {
      expect(diff(ctx(), { paths: [bad] }), String(bad)).toEqual({
        text: 'paths must be a list of paths',
        isError: true,
      });
    }
    expect(show(ctx(), { ref: 'HEAD', path: '' }).text).toBe('path must be a repository path');
    expect(show(ctx(), { ref: 'HEAD', path: 5 }).text).toBe('path must be a repository path');
    expect(show(ctx(), { ref: ['HEAD'], path: 'src/a.ts' }).text).toBe('ref must be HEAD or origin/main');
  });
  it('splits a diff to the byte: exactly the limit fits', () => {
    const line = `${'x'.repeat(PART_LIMIT / 2 - 1)}\n`;
    expect(splitParts(line + line)).toEqual([line + line]);
  });
  it('splits a diff to the byte: one more does not fit', () => {
    const line = `${'x'.repeat(PART_LIMIT / 2 - 1)}\n`;
    expect(splitParts(`${line}${line}y`)).toEqual([line + line, 'y']);
  });
  it('cuts a line over the limit', () => {
    // A line of the limit alone is one part; a byte more is cut inside it.
    expect(splitParts('x'.repeat(PART_LIMIT)).map((p) => p.length)).toEqual([PART_LIMIT]);
    expect(splitParts('x'.repeat(PART_LIMIT + 5)).map((p) => p.length)).toEqual([PART_LIMIT, 5]);
    // A line over the limit starts a part of its own.
    expect(splitParts(`short\n${'x'.repeat(PART_LIMIT + 5)}`).map((p) => p.length)).toEqual([6, PART_LIMIT, 5]);
  });
});

describe('GitHub tools, on their edges', () => {
  const comments = 'GET https://api.github.com/repos/o/r/issues/7/comments?per_page=100';
  const pulls = 'GET https://api.github.com/repos/o/r/pulls/7';
  const pullComments = 'GET https://api.github.com/repos/o/r/pulls/7/comments?per_page=100';
  const bot = { login: 'github-actions[bot]' };
  const marked = `${SUMMARY_MARKER}\nbody`;

  it('reads a PR whose comments have no author, and skips a summary that is malformed', async () => {
    const result = await pr(
      ctx({
        [pulls]: [200, { title: 'T' }],
        [pullComments]: [200, [{ path: 'a.ts', line: 1, body: 'x' }, null]],
        [comments]: [
          200,
          [
            { id: 1, body: marked },
            { id: 2, body: 5, user: bot },
            { id: '3', body: marked, user: bot },
            { id: 4, body: 'no marker', user: bot },
            { body: marked, user: bot },
            { id: 6, body: marked, user: { login: 7 } },
            null,
          ],
        ],
      }),
    );
    const data = JSON.parse(result.text) as Json;
    expect(data.earlierSummary).toBeNull();
    expect(data.reviewComments).toEqual([{ path: 'a.ts', line: 1, body: 'x' }, {}]);
  });
  it('posts the body as it is when it already starts with the marker, never doubling it', async () => {
    const calls: { url: string; method?: string; body?: string }[] = [];
    const route = 'POST https://api.github.com/repos/o/r/issues/7/comments';
    const sent = async (body: unknown) => {
      calls.length = 0;
      const result = await postSummary(ctx({ [comments]: [200, []], [route]: [201, { id: 1 }] }, calls), { body });
      return { result, sent: (JSON.parse(calls.at(-1)?.body ?? '{}') as Json).body };
    };
    expect((await sent(`${SUMMARY_MARKER}\nfirst`)).sent).toBe(`${SUMMARY_MARKER}\nfirst`);
    expect((await sent(`first\n${SUMMARY_MARKER}`)).sent).toBe(`${SUMMARY_MARKER}\nfirst\n${SUMMARY_MARKER}`);
    for (const bad of ['', '  \n', 5, undefined]) {
      expect((await sent(bad)).result, String(bad)).toEqual({
        text: 'body must be the summary',
        isError: true,
      });
    }
  });
});
