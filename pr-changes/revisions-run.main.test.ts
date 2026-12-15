import { beforeEach, describe, expect, it, vi } from 'vitest';

const { ghApi } = vi.hoisted(() => ({ ghApi: vi.fn() }));
vi.mock('../lib/comment.ts', async (original) => ({
  ...(await original<typeof import('../lib/comment.ts')>()),
  ghApi,
}));

const { main } = await import('./revisions-run.ts');

const A = 'a'.repeat(40);
const B = 'b'.repeat(40);
const BODY = `## Goal\n\nMake it work.\n\n<!-- pr-changes:revisions -->\n<!-- /pr-changes:revisions -->\n`;

/** The calls main made, the PATCH among them. */
function serve(writes: unknown[][]) {
  ghApi.mockImplementation((method: string, route: string, body?: unknown, options?: unknown) => {
    if (method === 'PATCH') {
      writes.push([route, body, options]);
      return {};
    }
    if (route.includes('/timeline')) return [];
    if (route.includes('/compare/')) {
      return { status: 'ahead', behind_by: 0, commits: [{ sha: '1' }] };
    }
    if (route.includes('/pulls/')) {
      return {
        state: 'open',
        user: { login: 'person' },
        head: { ref: 'feature', sha: B, repo: { full_name: 'o/r' } },
        labels: [],
      };
    }
    return { body: BODY };
  });
}

describe('main, with the GitHub calls faked', () => {
  beforeEach(() => {
    ghApi.mockReset();
  });
  const env = (extra: Record<string, string | undefined>): Record<string, string | undefined> => ({
    GITHUB_REPOSITORY: 'o/r',
    NUMBER: '5',
    ...extra,
  });

  it('writes with the person’s token, and only that call carries it', () => {
    const writes: unknown[][] = [];
    serve(writes);
    const vars = env({ UPLOAD_TOKEN: 'secret', BEFORE: A });
    expect(main(vars)).toBe(true);
    expect(vars.UPLOAD_TOKEN).toBeUndefined();
    expect(writes).toHaveLength(1);
    expect(writes[0][0]).toBe('repos/o/r/issues/5');
    expect(writes[0][2]).toEqual({ token: 'secret' });
    expect(String((writes[0][1] as { body: string }).body)).toContain(
      `<b>👉 <a href="https://github.com/o/r/commit/${B}">`,
    );
  });

  it('needs the token to write', () => {
    serve([]);
    expect(() => main(env({ BEFORE: A }))).toThrow(/BOT_PR_TOKEN/);
  });

  it('reads BEFORE only when it is a whole sha', () => {
    for (const before of [undefined, '', 'abc', `${A}0`, `0${A}`, A.toUpperCase(), `${A}\n`]) {
      const writes: unknown[][] = [];
      serve(writes);
      expect(main(env({ UPLOAD_TOKEN: 't', BEFORE: before }))).toBe(false);
      expect(writes).toEqual([]);
    }
  });
});
