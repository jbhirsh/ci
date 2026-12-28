import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { program } from '../lib/test-programs.ts';
import { ghApi } from '../lib/comment.ts';
import { main } from './run.ts';
import { REPO, SLOT, routes } from './test-run.ts';

vi.mock('node:child_process', async () => (await import('../lib/test-programs.ts')).childProcess);

// main reaches GitHub through ghApi (`gh`): the main test stubs it.
vi.mock('../lib/comment.ts', async (importOriginal) => ({
  ...(await importOriginal()),
  ghApi: vi.fn(),
}));

describe('main with a token', () => {
  const indexed = `## Changes\n\n${SLOT}\n\n<!-- pr-changes:index -->\n\n<!-- /pr-changes:index -->\n`;
  const answer = (body: string) =>
    vi.mocked(ghApi).mockImplementation((method, route) => {
      const key = `${method} ${route}`;
      if (key === `GET repos/${REPO}/issues/5`) return { body };
      if (!(key in routes)) throw new Error(`unexpected ${key}`);
      return routes[key];
    });
  const env = (extra: Record<string, string>) => ({
    GITHUB_REPOSITORY: REPO,
    NUMBER: '5',
    UPLOAD_TOKEN: 'person',
    TOKEN_LOGIN: 'owner',
    ...extra,
  });

  it('on a push, attaches through gh in the runner folder, for this repo and PR, and reads the description back', async () => {
    answer(indexed);
    const called: string[] = [];
    program('gh', (args, { cwd }) => {
      called.push(`${cwd} ${args.join(' ')}`);
      return '';
    });
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    const runner = mkdtempSync(path.join(tmpdir(), 'runner-'));
    await main(env({ EVENT_ACTION: 'synchronize', SENDER: 'owner', RUNNER_TEMP: runner }));
    expect(called).toContainEqual(
      expect.stringMatching(new RegExp(`^${runner}/pr-changes pr edit 5 --repo ${REPO} --body-file`)),
    );
    const lines = log.mock.calls.map((c) => String(c[0]));
    expect(lines.some((l) => /attaching the pictures failed/.test(l))).toBe(false);
    expect(lines.some((l) => /no link came back/.test(l))).toBe(true);
    log.mockRestore();
  });
});
