import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { attachToPr } from './publish.ts';
import type { Command } from '../lib/gh.ts';

afterEach(() => {
  vi.unstubAllEnvs();
});

type Call = { args: string[]; env: Record<string, string | undefined> | undefined };

/** A gh that answers `pr view` with a description and records every call. */
function fakeGh(body: string) {
  const calls: Call[] = [];
  const gh: Command = (args, options) => {
    calls.push({ args, env: options?.env });
    const out = args[1] === 'view' ? JSON.stringify({ body, headRefOid: 'abc' }) : '';
    return { status: 0, stdout: out, stderr: '' };
  };
  return { gh, calls };
}

const run = (readToken: string | undefined) => {
  const fake = fakeGh('What changes.');
  attachToPr({
    repo: 'o/r',
    pr: '3',
    cwd: mkdtempSync(path.join(tmpdir(), 'read-token-')),
    scenarios: [],
    gh: fake.gh,
    log: () => {},
    readToken,
    change: (body) => body,
  });
  return fake.calls;
};

describe("attachToPr's reads", () => {
  it('use the read token, merged over the environment, when one is given', () => {
    vi.stubEnv('READ_TOKEN_TEST_MARK', 'kept');
    const views = run('actions-token').filter((c) => c.args[1] === 'view');
    expect(views.length).toBeGreaterThan(0);
    for (const view of views) {
      expect(view.env?.GH_TOKEN).toBe('actions-token');
      expect(view.env?.READ_TOKEN_TEST_MARK).toBe('kept');
    }
  });

  it("leave gh's own environment alone when none is given", () => {
    const views = run(undefined).filter((c) => c.args[1] === 'view');
    expect(views.length).toBeGreaterThan(0);
    for (const view of views) expect(view.env).toBeUndefined();
  });

  it('treat an empty token as none', () => {
    for (const view of run('').filter((c) => c.args[1] === 'view')) {
      expect(view.env).toBeUndefined();
    }
  });
});
