import { chmodSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { main } from './attach.ts';
import type { Io } from './attach.ts';
import { HEAD, REPO, handoff } from './test-attach-leftover.ts';

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe('main: hiding an old upload comment with gh', () => {
  it('asks GraphQL to mark it outdated, with the Actions token', () => {
    const { h, dir } = handoff();
    const withLegacy = { ...h, pictures: [], assets: ['0000000a-1111'], legacy: ['NODE1'] };
    writeFileSync(path.join(dir, 'attach.json'), JSON.stringify(withLegacy));
    const bin = mkdtempSync(path.join(tmpdir(), 'fake-gh-'));
    const log = path.join(bin, 'calls.log');
    writeFileSync(path.join(bin, 'gh'), `#!/bin/sh\nprintf '%s\\n' "$*" >> '${log}'\n`);
    chmodSync(path.join(bin, 'gh'), 0o755);
    vi.stubEnv('PATH', `${bin}${path.delimiter}${process.env.PATH}`);
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const api: Io['api'] = (method, route) =>
      route.endsWith('/pulls/5') ? { head: { sha: HEAD } } : { body: 'Goal.', state: 'open' };
    main({ HANDOFF_DIR: dir, GITHUB_REPOSITORY: REPO, KIND: 'pr', NUMBER: '5' }, { api });
    const calls = readFileSync(log, 'utf8').trim().split('\n');
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatch(/^api graphql -f query=mutation\(\$id: ID!\) \{ minimizeComment/);
    expect(calls[0]).toContain('classifier: OUTDATED');
    expect(calls[0].endsWith('-f id=NODE1')).toBe(true);
  });
});
