import { describe, expect, it } from 'vitest';
import { main } from './box-run.ts';

const blob = { content: Buffer.from(['// slow-test: git', "it('t', f)"].join('\n')).toString('base64') };

/** A PR whose one test file excuses one test, on an empty base, and its description. */
function pr(body: string | null, excused = true) {
  const writes: { body: unknown; token?: string }[] = [];
  const api = (method: string, route: string, sent?: Record<string, unknown>, options?: { token?: string }) => {
    if (method === 'PATCH') writes.push({ body: sent?.body, ...options });
    if (route.includes('/files')) return excused ? [{ filename: 'a.test.ts', status: 'added', sha: 'h' }] : [];
    if (route.includes('git/blobs')) return blob;
    if (route.includes('compare')) return { merge_base_commit: { sha: 'M' } };
    if (route.includes('issues')) return { body };
    return { base: { sha: 'B' }, head: { sha: 'H' } };
  };
  return { api, writes };
}

const env = (more: Record<string, string> = {}) => ({ GITHUB_REPOSITORY: 'o/r', NUMBER: '1', ...more });

describe('the slow tests box step', () => {
  it('writes the box with the app token, which no later call inherits', () => {
    const { api, writes } = pr(null);
    const vars = env({ WRITE_TOKEN: 'app', UPLOAD_TOKEN: 'person' });
    const out: string[] = [];
    expect(main(vars, api, (l) => out.push(l))).toBe(true);
    expect(writes).toEqual([{ body: expect.stringContaining('Slow tests approved') as unknown, token: 'app' }]);
    expect(Object.keys(vars)).toEqual(['GITHUB_REPOSITORY', 'NUMBER']);
    expect(out).toEqual(['test-limits: the description lists 1 new slow tests.']);
  });

  it('falls back to the person token, then the Actions one', () => {
    const person = pr('');
    main(env({ WRITE_TOKEN: '', UPLOAD_TOKEN: 'person' }), person.api, () => {});
    expect(person.writes[0].token).toBe('person');
    const actions = pr('');
    main(env(), actions.api, () => {});
    expect(actions.writes[0]).not.toHaveProperty('token');
  });

  it('writes nothing when the description needs nothing', () => {
    const { api, writes } = pr('Mine.', false);
    expect(main(env(), api)).toBe(false);
    expect(writes).toEqual([]);
  });

  it('prints the box for a PR it may not write, and passes on any other failure', () => {
    const failing = (why: string) => {
      const { api } = pr('');
      return (method: string, route: string) => {
        if (method === 'PATCH') throw new Error(why);
        return api(method, route);
      };
    };
    const out: string[] = [];
    expect(main(env(), failing('HTTP 403: Resource not accessible'), (l) => out.push(l))).toBe(false);
    expect(out[0]).toContain('add its box by hand');
    expect(() => main(env(), failing('HTTP 500'), () => {})).toThrow('HTTP 500');
  });
});
