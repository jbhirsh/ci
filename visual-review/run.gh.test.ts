import { chmodSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { main } from './run.ts';
import type { Api } from '../lib/comment.ts';

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

const ENV = {
  GITHUB_REPOSITORY: 'jbhirsh/app',
  GH_TOKEN: 'actions',
  UPLOAD_TOKEN: 'bot',
  TARGET: '{"kind":"issue","number":9,"run":1}',
  HANDOFF_DIR: '/nowhere',
};
const api: Api = () => {
  throw new Error('no api here');
};

function app() {
  const root = mkdtempSync(path.join(tmpdir(), 'app-'));
  mkdirSync(path.join(root, '.github'));
  writeFileSync(
    path.join(root, '.github/ci.json'),
    JSON.stringify({ 'visual-review': { workflow: 'v.yml', job: 'v', folders: ['f'] } }),
  );
  vi.stubEnv('APP_ROOT', root);
}

describe('main: gh that fails or is not there', () => {
  it('passes its stderr on to the log, and fails with its status and stderr kept on the error', () => {
    app();
    const dir = mkdtempSync(path.join(tmpdir(), 'fake-gh-'));
    writeFileSync(path.join(dir, 'gh'), '#!/bin/sh\necho "boom: $GH_TOKEN" >&2\nexit 3\n');
    chmodSync(path.join(dir, 'gh'), 0o755);
    vi.stubEnv('PATH', `${dir}${path.delimiter}${process.env.PATH}`);
    const write = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
    let caught: unknown;
    try {
      main(ENV, { api });
    } catch (e) {
      caught = e;
    }
    expect(write).toHaveBeenCalledWith('boom: bot\n');
    expect(caught).toBeInstanceOf(Error);
    expect(caught).toMatchObject({
      message: 'Command failed: gh api user --jq .login',
      status: 3,
      stderr: 'boom: bot\n',
    });
  });

  it('says gh could not be started, rather than that it failed', () => {
    app();
    vi.stubEnv('PATH', mkdtempSync(path.join(tmpdir(), 'no-gh-')));
    vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
    expect(() => main(ENV, { api })).toThrow(/ENOENT/);
  });
});
