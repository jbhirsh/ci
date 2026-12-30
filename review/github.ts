// The review's own GitHub REST calls (skip.ts, tools.ts). Plain fetch with the job's token, never
// `gh`. The reviewer's process never gets the token (sdk.ts).

import { must } from '../lib/must.ts';

export type Fetch = (
  url: string,
  init?: { method?: string; headers?: Record<string, string>; body?: string },
) => Promise<{
  ok: boolean;
  status: number;
  json: () => Promise<unknown>;
  text: () => Promise<string>;
  headers: { get: (name: string) => string | null };
}>;

export type GitHub = {
  get: (path: string) => Promise<unknown>;
  /** every page of a list */
  list: (path: string) => Promise<unknown[]>;
  send: (method: 'POST' | 'PATCH', path: string, body: unknown) => Promise<unknown>;
};

const API = 'https://api.github.com';

/**
 * A client for the REST API, with this token.
 */
export function github(token: string, fetchImpl: Fetch = fetch): GitHub {
  if (!token) throw new Error('no GitHub token');
  const headers = {
    authorization: `Bearer ${token}`,
    accept: 'application/vnd.github+json',
    'x-github-api-version': '2022-11-28',
    'user-agent': 'jbhirsh-ci-review',
  };
  const call = async (url: string, method = 'GET', body: unknown = undefined) => {
    const res = await fetchImpl(url.startsWith('http') ? url : `${API}${url}`, {
      method,
      headers: body === undefined ? headers : { ...headers, 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
    if (!res.ok) {
      const text = await res.text().catch(() => '');
      throw new Error(`GitHub ${method} ${url} failed: ${res.status} ${text.slice(0, 300)}`);
    }
    return res;
  };
  return {
    get: async (path) => (await call(path)).json(),
    list: async (path) => {
      const all: unknown[] = [];
      let url = `${path}${path.includes('?') ? '&' : '?'}per_page=100`;
      for (let page = 0; page < 30 && url; page++) {
        const res = await call(url);
        const items = await res.json();
        if (Array.isArray(items)) all.push(...items);
        url = nextLink(res.headers.get('link')) ?? '';
      }
      return all;
    },
    send: async (method, path, body) => (await call(path, method, body)).json(),
  };
}

/**
 * The `rel="next"` URL of a Link header, if any.
 */
export function nextLink(link: string | null): string | null {
  const m = /<([^<>]+)>;\s*rel="next"/.exec(link ?? '');
  return m ? must(m[1]) : null;
}
