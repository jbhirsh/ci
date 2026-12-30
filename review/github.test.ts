import { describe, expect, it } from 'vitest';
import { fakeFetch } from './fakeFetch.ts';
import { github, nextLink, type Fetch } from './github.ts';

const HEADERS = {
  authorization: 'Bearer t0k',
  accept: 'application/vnd.github+json',
  'x-github-api-version': '2022-11-28',
  'user-agent': 'jbhirsh-ci-review',
};

/** A fetch that fails every call with this status, its text from `text`. */
const failing =
  (status: number, text: () => Promise<string>): Fetch =>
  () =>
    Promise.resolve({
      ok: false,
      status,
      json: () => Promise.resolve({}),
      text,
      headers: { get: () => null },
    });

describe('github', () => {
  it('needs a token', () => {
    expect(() => github('')).toThrow('no GitHub token');
  });
  it('gets, sends and follows every page of a list', async () => {
    const calls: {
      url: string;
      method?: string;
      body?: string;
      headers?: Record<string, string>;
    }[] = [];
    const api = github(
      't0k',
      fakeFetch(
        {
          'GET https://api.github.com/repos/o/r': [200, { name: 'r' }],
          'GET https://api.github.com/x?per_page=100': [
            200,
            [1, 2],
            '<https://api.github.com/x?per_page=100&page=2>; rel="next"',
          ],
          'GET https://api.github.com/x?per_page=100&page=2': [200, [3]],
          'POST https://api.github.com/c': [201, { id: 9 }],
        },
        calls,
      ),
    );
    expect(await api.get('/repos/o/r')).toEqual({ name: 'r' });
    expect(await api.list('/x')).toEqual([1, 2, 3]);
    expect(await api.send('POST', '/c', { body: 'hi' })).toEqual({ id: 9 });
    expect(calls[0].headers?.authorization).toBe('Bearer t0k');
    expect(calls.at(-1)?.body).toBe('{"body":"hi"}');
  });
  it('sends a JSON body with its content type, and a read with neither', async () => {
    const calls: {
      url: string;
      method?: string;
      body?: string;
      headers?: Record<string, string>;
    }[] = [];
    const api = github(
      't0k',
      fakeFetch(
        {
          'GET https://api.github.com/r': [200, {}],
          'PATCH https://api.github.com/c': [200, {}],
        },
        calls,
      ),
    );
    await api.get('/r');
    await api.send('PATCH', '/c', { body: 'hi' });
    expect(calls).toEqual([
      { url: 'https://api.github.com/r', method: 'GET', headers: HEADERS, body: undefined },
      {
        url: 'https://api.github.com/c',
        method: 'PATCH',
        headers: { ...HEADERS, 'content-type': 'application/json' },
        body: '{"body":"hi"}',
      },
    ]);
  });
  it('skips a page that is not a list', async () => {
    const api = github('t', fakeFetch({ 'GET https://api.github.com/x?per_page=100': [200, {}] }));
    expect(await api.list('/x')).toEqual([]);
  });
  it('adds per_page to a path that has a query already', async () => {
    const api = github('t', fakeFetch({ 'GET https://api.github.com/x?state=all&per_page=100': [200, [1]] }));
    expect(await api.list('/x?state=all')).toEqual([1]);
  });
  it('reads at most 30 pages of a list', async () => {
    let calls = 0;
    const endless: Fetch = () => {
      calls++;
      // A runaway loop ends here rather than hanging the test.
      if (calls > 31) return Promise.reject(new Error('read past the cap'));
      return Promise.resolve({
        ok: true,
        status: 200,
        json: () => Promise.resolve([calls]),
        text: () => Promise.resolve(''),
        headers: { get: () => `<https://api.github.com/x?page=${calls + 1}>; rel="next"` },
      });
    };
    const items = await github('t', endless).list('/x');
    expect(calls).toBe(30);
    expect(items).toHaveLength(30);
  });
  it('throws on a failed call, saying which', async () => {
    const api = github('t', fakeFetch({}));
    await expect(api.get('/nope')).rejects.toThrow('GitHub GET /nope failed: 404');
  });
  it('keeps the first 300 characters of a failure', async () => {
    const api = github(
      't',
      failing(500, () => Promise.resolve('x'.repeat(301))),
    );
    await expect(api.get('/r')).rejects.toThrow(new Error(`GitHub GET /r failed: 500 ${'x'.repeat(300)}`));
  });
  it('still says which call failed when its body cannot be read', async () => {
    const api = github(
      't',
      failing(502, () => Promise.reject(new Error('reset'))),
    );
    await expect(api.get('/r')).rejects.toThrow(new Error('GitHub GET /r failed: 502 '));
  });
});

describe('nextLink', () => {
  it('finds the next page, or none', () => {
    expect(nextLink('<https://a/2>; rel="next", <https://a/9>; rel="last"')).toBe('https://a/2');
    expect(nextLink('<https://a/1>; rel="prev"')).toBeNull();
    expect(nextLink(null)).toBeNull();
    expect(nextLink('<https://a/3>;rel="next"')).toBe('https://a/3');
  });
});
