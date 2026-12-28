import { createServer } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import { buildArgs, buildEnv, freePort, namesPort, remoteBranch } from './build.ts';

afterEach(() => {
  delete process.env.GIF_FAKE_PREVIEW;
  delete process.env.GIF_TEST_GONE;
});

describe('remoteBranch', () => {
  it("names a remote's branch to fetch, and nothing for any other ref", () => {
    expect(remoteBranch('origin/main')).toEqual({ remote: 'origin', branch: 'main' });
    expect(remoteBranch('upstream/feature/x')).toEqual({ remote: 'upstream', branch: 'feature/x' });
    expect(remoteBranch('main')).toBeNull();
    expect(remoteBranch('abc123')).toBeNull();
    // A remote's name only at the start, and the whole ref one line.
    expect(remoteBranch('fork/origin/main')).toBeNull();
    expect(remoteBranch('origin/main\nx')).toBeNull();
  });
});

describe('buildEnv and buildArgs', () => {
  it("sets the settings' variables over the shell's, and drops the ones it names", () => {
    expect(
      buildEnv(
        { PATH: '/bin', SENTRY_AUTH_TOKEN: 'secret', VERCEL_ENV: 'preview' },
        { mode: undefined, env: { VERCEL_ENV: 'production' }, unsetEnv: ['SENTRY_AUTH_TOKEN'] },
      ),
    ).toEqual({ PATH: '/bin', VERCEL_ENV: 'production' });
  });

  it('builds into outDir, in the mode asked if any', () => {
    expect(buildArgs('vite.js', 'dist', 'test')).toEqual([
      'vite.js',
      'build',
      '--mode',
      'test',
      '--outDir',
      'dist',
      '--emptyOutDir',
      '--logLevel',
      'error',
    ]);
    expect(buildArgs('vite.js', 'dist', undefined)).toEqual([
      'vite.js',
      'build',
      '--outDir',
      'dist',
      '--emptyOutDir',
      '--logLevel',
      'error',
    ]);
  });
});

describe('freePort', () => {
  it("fails on a host it can't listen on", async () => {
    // TEST-NET-1 (RFC 5737): an address no machine of ours holds.
    await expect(freePort('192.0.2.1')).rejects.toMatchObject({ code: 'EADDRNOTAVAIL' });
  });

  it('finds a port that can be listened on', async () => {
    const port = await freePort();
    expect(port).toBeGreaterThan(0);
    await new Promise((done, failed) => {
      const server = createServer();
      server.once('error', failed);
      server.listen(port, '127.0.0.1', () => server.close(() => done(undefined)));
    });
  });
});

describe('namesPort', () => {
  const line = '  \x1b[32m➜\x1b[39m  \x1b[1mLocal\x1b[22m:   \x1b[36mhttp://127.0.0.1:\x1b[1m4173\x1b[22m/\x1b[39m\n';

  it("finds Vite's line for the port, through its colour codes and whatever host it names", () => {
    expect(namesPort(line, 4173)).toBe(true);
    expect(namesPort('  ➜  Local:   http://localhost:4173/\n', 4173)).toBe(true);
    expect(namesPort('  ➜  Network: http://[::1]:4173/\n', 4173)).toBe(true);
    expect(namesPort('  ➜  Local:   https://localhost:4173/\n', 4173)).toBe(true);
  });

  it('waits for the whole line, and for its own port', () => {
    // Each prefix of the line, as the pipe may cut it, until the slash after the port.
    const end = line.indexOf('/\x1b[39m');
    for (let at = 0; at <= end; at++) expect(namesPort(line.slice(0, at), 4173)).toBe(false);
    expect(namesPort(line.slice(0, end + 1), 4173)).toBe(true);
    expect(namesPort(line, 417)).toBe(false);
    expect(namesPort(line, 41730)).toBe(false);
    expect(namesPort('port 4173 is in use, trying another one\n', 4173)).toBe(false);
  });
});
