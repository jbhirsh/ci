// A fetch for testing GitHub calls (github.ts): answers from a route
// table and records calls.

import type { Fetch } from './github.ts';

/**
 * A fetch that answers from a table of URL → [status, body, link header].
 */
export function fakeFetch(
  routes: Record<string, [number, unknown, string?]>,
  calls: { url: string; method?: string; body?: string; headers?: Record<string, string> }[] = [],
): Fetch {
  return (url, init = {}) => {
    calls.push({ url, ...init });
    const key = `${init.method ?? 'GET'} ${url}`;
    const [status, body, link] = routes[key] ?? [404, { message: `no route ${key}` }];
    return Promise.resolve({
      ok: status >= 200 && status < 300,
      status,
      json: () => Promise.resolve(body),
      text: () => Promise.resolve(JSON.stringify(body)),
      headers: { get: (name) => (name === 'link' ? (link ?? null) : null) },
    });
  };
}
