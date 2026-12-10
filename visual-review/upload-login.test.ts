import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { main } from './run.ts';
import type { Api } from '../lib/comment.ts';

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

const PR5 = '{"kind":"pr","number":5,"run":11}';

/** An app checkout with a visual-review key, made APP_ROOT. */
function app() {
  const root = mkdtempSync(path.join(tmpdir(), 'app-'));
  mkdirSync(path.join(root, '.github'));
  writeFileSync(
    path.join(root, '.github/ci.json'),
    JSON.stringify({ 'visual-review': { workflow: 'v.yml', job: 'v', folders: ['f'] } }),
  );
  vi.stubEnv('APP_ROOT', root);
}

/** gh that records its calls and fails any that gets past the login. */
function recordingGh(login: string) {
  const calls: string[][] = [];
  const gh = (_token: string, args: string[]) => {
    calls.push(args);
    if (args[0] === 'api' && args[1] === 'user') return login;
    throw new Error('stop after the login');
  };
  return { gh, calls };
}

const api: Api = () => ({});

describe("the uploader's login", () => {
  it("is the action's UPLOAD_LOGIN, with no call on the token", () => {
    app();
    const { gh, calls } = recordingGh('someone-else');
    expect(() =>
      main(
        {
          GITHUB_REPOSITORY: 'a/b',
          UPLOAD_TOKEN: 'bot',
          UPLOAD_LOGIN: 'jbhirsh',
          HANDOFF_DIR: '/h',
          TARGET: PR5,
        },
        { api, gh },
      ),
    ).toThrow();
    expect(calls.filter((args) => args[0] === 'api' && args[1] === 'user')).toEqual([]);
  });

  it('is asked of the token when the action names none', () => {
    app();
    const { gh, calls } = recordingGh('jbhirsh\n');
    expect(() =>
      main(
        { GITHUB_REPOSITORY: 'a/b', UPLOAD_TOKEN: 'bot', HANDOFF_DIR: '/h', TARGET: PR5 },
        { api, gh },
      ),
    ).toThrow();
    expect(calls[0]).toEqual(['api', 'user', '--jq', '.login']);
  });

  it('is trimmed, so a blank UPLOAD_LOGIN still falls back to the token', () => {
    app();
    const { gh, calls } = recordingGh('jbhirsh');
    expect(() =>
      main(
        {
          GITHUB_REPOSITORY: 'a/b',
          UPLOAD_TOKEN: 'bot',
          UPLOAD_LOGIN: '',
          HANDOFF_DIR: '/h',
          TARGET: PR5,
        },
        { api, gh },
      ),
    ).toThrow();
    expect(calls[0]).toEqual(['api', 'user', '--jq', '.login']);
  });
});
