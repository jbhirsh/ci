import { describe, expect, it } from 'vitest';
import { AUTHOR, PAGES, findComment, statusOf } from './comment.ts';
import type { Api } from './comment.ts';

describe('statusOf', () => {
  it("reads an error's status, or the one gh's message names", () => {
    expect(statusOf(Object.assign(new Error('x'), { status: 404 }))).toBe(404);
    expect(statusOf({ stderr: 'gh: Forbidden (HTTP 403)' })).toBe(403);
    expect(statusOf(new Error('timeout'))).toBeNull();
    expect(statusOf(null)).toBeNull();
  });

  it("reads gh's status from the message alone", () => {
    expect(statusOf(new Error('gh: Not Found (HTTP 404)'))).toBe(404);
  });

  it('takes only a number of 100 or more as the status, else reads the message', () => {
    expect(statusOf({ status: 100 })).toBe(100);
    expect(statusOf({ status: 1, message: 'gh: Not Found (HTTP 404)' })).toBe(404);
    expect(statusOf({ status: '503', message: 'gh: Not Found (HTTP 404)' })).toBe(404);
  });

  it('reads nothing from what is not an object, a function included', () => {
    expect(statusOf(Object.assign(() => {}, { status: 404 }))).toBeNull();
    expect(statusOf('gh: Not Found (HTTP 404)')).toBeNull();
  });
});

describe('findComment', () => {
  const marker = '<!-- tool -->';

  it("finds the marked comment AUTHOR wrote, not anyone else's", () => {
    const api: Api = () => [
      { id: 1, body: `${marker} x`, user: { login: 'someone' } },
      { id: 2, body: 'other', user: { login: AUTHOR } },
      { id: 4, body: null, user: { login: AUTHOR } },
      { id: 3, body: `${marker}\nmine`, user: { login: AUTHOR } },
    ];
    expect(findComment(api, 'o/r', 5, marker)).toEqual({ id: 3, body: `${marker}\nmine` });
    expect(findComment(api, 'o/r', 5, '<!-- other -->')).toBeNull();
    expect(findComment(() => null, 'o/r', 5, marker)).toBeNull();
  });

  it('pages until a short page, at most PAGES', () => {
    const routes: string[] = [];
    const full = Array.from({ length: 100 }, (_, i) => ({ id: i, body: '', user: null }));
    const api: Api = (_method, route) => (routes.push(route), full);
    expect(findComment(api, 'o/r', 5, marker)).toBeNull();
    expect(routes).toHaveLength(PAGES);
    expect(routes[1]).toBe('repos/o/r/issues/5/comments?per_page=100&page=2');
  });

  it('stops at a short page', () => {
    const routes: string[] = [];
    const api: Api = (_method, route) => (routes.push(route), [{ id: 1, body: '', user: null }]);
    expect(findComment(api, 'o/r', 5, marker)).toBeNull();
    expect(routes).toEqual(['repos/o/r/issues/5/comments?per_page=100&page=1']);
  });
});
