import { beforeEach, describe, expect, it, vi } from 'vitest';

// The app's token (WRITE_TOKEN) and the accounts whose edits are the run's own
// (TOKEN_LOGIN, comma-separated): what run.ts's and revisions-run.ts's mains do
// with them. The GitHub calls are faked.
const { ghApi } = vi.hoisted(() => ({ ghApi: vi.fn() }));
vi.mock('../lib/comment.ts', async (original) => ({
  ...(await original<typeof import('../lib/comment.ts')>()),
  ghApi,
}));

const run = await import('./run.ts');
const revisions = await import('./revisions-run.ts');

const REPO = 'o/r';
const A = 'a'.repeat(40);
const B = 'b'.repeat(40);
const SLOT = '<!-- pr-changes:change:1 -->\n<!-- /pr-changes:change:1 -->';
const INDEXED = `## Changes\n\n${SLOT}\n\n<!-- pr-changes:index -->\n\n<!-- /pr-changes:index -->\n`;
const REVISIONS = `## Goal\n\nMake it work.\n\n<!-- pr-changes:revisions -->\n<!-- /pr-changes:revisions -->\n`;

type Call = { method: string; route: string; token?: string };

/** Fakes every GitHub call, and records them with the token each carried. */
function serve(body: string): Call[] {
  const calls: Call[] = [];
  ghApi.mockImplementation(
    (method: string, route: string, _body?: unknown, options?: { token?: string }) => {
      calls.push({ method, route, token: options?.token });
      if (method === 'PATCH') return {};
      if (route.includes('/timeline')) return [];
      if (route.includes('/compare/')) {
        return { status: 'ahead', behind_by: 0, commits: [{ sha: '1' }] };
      }
      if (route.includes('/commits')) return [];
      if (route.includes('/pulls/')) {
        return {
          state: 'open',
          user: { login: 'person' },
          head: { ref: 'feature', sha: B, repo: { full_name: REPO } },
          labels: [],
        };
      }
      return { body };
    },
  );
  return calls;
}

const patches = (calls: Call[]) => calls.filter((c) => c.method === 'PATCH');

describe('uploadAllowed, with more than one own account', () => {
  const own = (sender: string, logins = 'owner,ci-app[bot]') => {
    const verdict = run.uploadAllowed({
      UPLOAD_TOKEN: 't',
      TOKEN_LOGIN: logins,
      EVENT_ACTION: 'edited',
      SENDER: sender,
    });
    return verdict.ok && verdict.ownEdit;
  };

  it('takes any listed account as the token’s own, whole, and no other', () => {
    expect(own('owner')).toBe(true);
    expect(own('ci-app[bot]')).toBe(true);
    expect(own('ci-app')).toBe(false);
    expect(own('own')).toBe(false);
    expect(own('someone')).toBe(false);
  });

  it('takes no sender as own when no account is given', () => {
    const verdict = run.uploadAllowed({ UPLOAD_TOKEN: 't', EVENT_ACTION: 'edited', SENDER: '' });
    expect(verdict.ok && verdict.ownEdit).toBe(false);
  });

  it('takes a run that was not an edit as no one’s own', () => {
    const verdict = run.uploadAllowed({
      UPLOAD_TOKEN: 't',
      TOKEN_LOGIN: 'owner',
      EVENT_ACTION: 'synchronize',
      SENDER: 'owner',
    });
    expect(verdict.ok && verdict.ownEdit).toBe(false);
  });
});

describe('the fill, with an app token', () => {
  beforeEach(() => {
    ghApi.mockReset();
  });
  const env = (extra: Record<string, string | undefined>): Record<string, string | undefined> => ({
    GITHUB_REPOSITORY: REPO,
    NUMBER: '5',
    TOKEN_LOGIN: 'owner,ci-app[bot]',
    EVENT_ACTION: 'edited',
    SENDER: 'ci-app[bot]',
    ...extra,
  });

  it('writes with the app’s token, and takes both tokens out of the environment', async () => {
    const calls = serve(INDEXED);
    const vars = env({ UPLOAD_TOKEN: 'person', WRITE_TOKEN: 'app' });
    await run.main(vars);
    expect(patches(calls)).toEqual([expect.objectContaining({ token: 'app' })]);
    expect(vars.UPLOAD_TOKEN).toBeUndefined();
    expect(vars.WRITE_TOKEN).toBeUndefined();
  });

  it('writes with the person’s token when there is no app’s', async () => {
    const calls = serve(INDEXED);
    await run.main(env({ UPLOAD_TOKEN: 'person' }));
    expect(patches(calls)).toEqual([expect.objectContaining({ token: 'person' })]);
  });

  it('writes with the app’s token alone when there is no person’s', async () => {
    const calls = serve(INDEXED);
    await run.main(env({ WRITE_TOKEN: 'app' }));
    expect(patches(calls)).toEqual([expect.objectContaining({ token: 'app' })]);
  });

  it('writes with the Actions token when there is neither', async () => {
    const calls = serve(INDEXED);
    await run.main(env({}));
    expect(patches(calls)).toEqual([expect.objectContaining({ token: undefined })]);
  });
});

describe('the Revisions row, with an app token', () => {
  beforeEach(() => {
    ghApi.mockReset();
  });
  const env = (extra: Record<string, string | undefined>): Record<string, string | undefined> => ({
    GITHUB_REPOSITORY: REPO,
    NUMBER: '5',
    BEFORE: A,
    ...extra,
  });

  it('writes with the app’s token, and takes both out of the environment', () => {
    const calls = serve(REVISIONS);
    const vars = env({ UPLOAD_TOKEN: 'person', WRITE_TOKEN: 'app' });
    expect(revisions.main(vars)).toBe(true);
    expect(patches(calls)).toEqual([expect.objectContaining({ token: 'app' })]);
    expect(vars.UPLOAD_TOKEN).toBeUndefined();
    expect(vars.WRITE_TOKEN).toBeUndefined();
  });

  it('writes with the app’s token alone when there is no person’s', () => {
    const calls = serve(REVISIONS);
    expect(revisions.main(env({ WRITE_TOKEN: 'app' }))).toBe(true);
    expect(patches(calls)).toEqual([expect.objectContaining({ token: 'app' })]);
  });

  it('writes with the person’s token when there is no app’s', () => {
    const calls = serve(REVISIONS);
    expect(revisions.main(env({ UPLOAD_TOKEN: 'person' }))).toBe(true);
    expect(patches(calls)).toEqual([expect.objectContaining({ token: 'person' })]);
  });

  it('needs a token to write', () => {
    serve(REVISIONS);
    expect(() => revisions.main(env({}))).toThrow(/BOT_PR_TOKEN/);
  });
});
