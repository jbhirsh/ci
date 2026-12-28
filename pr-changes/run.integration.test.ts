import { chmodSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ghApi } from '../lib/comment.ts';
import { main } from './run.ts';
import { REPO, SLOT, routes } from './test-run.ts';

// main reaches GitHub through ghApi (the real `gh`): the main test stubs it.
vi.mock('../lib/comment.ts', async (importOriginal) => ({
  ...(await importOriginal()),
  ghApi: vi.fn(),
}));

describe('main with a token', () => {
  afterEach(() => vi.unstubAllEnvs());
  const indexed = `## Changes\n\n${SLOT}\n\n<!-- pr-changes:index -->\n\n<!-- /pr-changes:index -->\n`;
  const answer = (body: string) =>
    vi.mocked(ghApi).mockImplementation((method, route) => {
      const key = `${method} ${route}`;
      if (key === `GET repos/${REPO}/issues/5`) return { body };
      if (!(key in routes)) throw new Error(`unexpected ${key}`);
      return routes[key];
    });
  const withGh = (script: string) => {
    const bin = mkdtempSync(path.join(tmpdir(), 'main-gh-'));
    const stub = path.join(bin, 'gh');
    writeFileSync(stub, `#!/bin/sh\n${script}\n`);
    chmodSync(stub, 0o755);
    vi.stubEnv('PATH', `${bin}:${process.env.PATH}`);
    return bin;
  };
  const env = (extra: Record<string, string>) => ({
    GITHUB_REPOSITORY: REPO,
    NUMBER: '5',
    UPLOAD_TOKEN: 'person',
    TOKEN_LOGIN: 'owner',
    ...extra,
  });

  it('on a push, attaches through gh in the runner folder, for this repo and PR, and reads the description back', async () => {
    answer(indexed);
    const bin = withGh('echo "$PWD $*" >> "$LOG_FILE"');
    const logFile = path.join(bin, 'calls.txt');
    vi.stubEnv('LOG_FILE', logFile);
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    const runner = mkdtempSync(path.join(tmpdir(), 'runner-'));
    await main(env({ EVENT_ACTION: 'synchronize', SENDER: 'owner', RUNNER_TEMP: runner }));
    const called = readFileSync(logFile, 'utf8');
    expect(called).toContain(`${runner}/pr-changes `);
    expect(called).toContain(`pr edit 5 --repo ${REPO} --body-file`);
    const lines = log.mock.calls.map((c) => String(c[0]));
    expect(lines.some((l) => /attaching the pictures failed/.test(l))).toBe(false);
    expect(lines.some((l) => /no link came back/.test(l))).toBe(true);
    log.mockRestore();
  });
});
