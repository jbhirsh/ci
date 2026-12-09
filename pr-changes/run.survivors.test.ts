import { afterEach, describe, expect, it, vi } from 'vitest';
import { ghApi } from '../lib/comment.ts';
import { main } from './run.ts';

vi.mock('../lib/comment.ts', async (importOriginal) => ({
  ...(await importOriginal()),
  ghApi: vi.fn(),
}));

const REPO = 'jbhirsh/app';
const A = 'a'.repeat(40);
const SLOT = '<!-- pr-changes:change:1 -->\n<!-- /pr-changes:change:1 -->';

afterEach(() => vi.mocked(ghApi).mockReset());

describe('main', () => {
  it("links each commit to the PR's own repository and number", async () => {
    const written: string[] = [];
    vi.mocked(ghApi).mockImplementation((method, route, body) => {
      const key = `${method} ${route}`;
      if (key === `GET repos/${REPO}/issues/5`) return { body: `## Changes\n\n${SLOT}\n` };
      if (key === `GET repos/${REPO}/pulls/5/commits?per_page=100&page=1`) {
        return [{ sha: A, commit: { message: 'Add a' }, parents: [1], author: { login: 'me' } }];
      }
      if (key === `GET repos/${REPO}/commits/${A}?per_page=100&page=1`) {
        return { files: [{ filename: 'src/a.ts', additions: 3, deletions: 1 }] };
      }
      if (key === `PATCH repos/${REPO}/issues/5`) {
        written.push((body as { body: string }).body);
        return {};
      }
      throw new Error(`unexpected ${key}`);
    });
    expect(await main({ GITHUB_REPOSITORY: REPO, NUMBER: '5' })).toBe(true);
    expect(written).toHaveLength(1);
    expect(written[0]).toContain(`https://github.com/${REPO}/commit/${A}`);
    expect(written[0]).toContain(`https://github.com/${REPO}/pull/5/files#diff-`);
  });
});
