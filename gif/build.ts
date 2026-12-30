// Local production builds for a recording: "before" from a ref in a temporary
// worktree, "after" from the checkout. The checkout's uncommitted changes
// count. Served by `vite preview`, never the dev server, which renders twice
// and runs unbundled code.
//
// A `gif.page` repo runs its own builder instead, `node <page> <outDir>` with
// no shell; cli.ts routes to outDir (route.ts).

import { execFileSync, spawn } from 'node:child_process';
import { mkdirSync, statSync, symlinkSync } from 'node:fs';
import { createServer } from 'node:net';
import path from 'node:path';
import { stripVTControlCharacters } from 'node:util';
import type { BuildSettings } from './settings.ts';
import type { ChildProcess } from 'node:child_process';
import type { AddressInfo } from 'node:net';
import { must } from '../lib/must.ts';

/**
 * Git in `cwd`, returning what it printed, trimmed.
 */
export function git(cwd: string, ...args: string[]) {
  return execFileSync('git', args, {
    cwd,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  }).trim();
}

/** The remote and branch to fetch for a remote-tracking ref, or null for a SHA or local branch. */
export function remoteBranch(ref: string): { remote: string; branch: string } | null {
  const match = /^(origin|upstream)\/(.+)$/.exec(ref);
  return match ? { remote: must(match[1]), branch: must(match[2]) } : null;
}

/**
 * Checks `ref` out in a new worktree, fetching a remote's first (falling back with a warning), and links node_modules.
 */
export function addBaseTree(root: string, ref: string, tree: string) {
  const remote = remoteBranch(ref);
  if (remote) {
    try {
      git(root, 'fetch', '--quiet', remote.remote, remote.branch);
    } catch {
      console.warn(`pr-gif: couldn't fetch ${ref}; using the copy here`);
    }
  }
  git(root, 'worktree', 'add', '--detach', '--quiet', tree, ref);
  symlinkSync(path.join(root, 'node_modules'), path.join(tree, 'node_modules'), 'dir');
}

/**
 * The environment a build runs in: the shell's, with the settings' `env`
 * set and its `unsetEnv` dropped.
 */
export function buildEnv(shell: Record<string, string | undefined>, settings: BuildSettings) {
  const env = { ...shell, ...settings.env };
  for (const name of settings.unsetEnv) Reflect.deleteProperty(env, name);
  return env;
}

/**
 * The arguments to the app's Vite for a production build of `cwd` into
 * `outDir`.
 */
export function buildArgs(vite: string, outDir: string, mode: string | undefined) {
  return [vite, 'build', ...(mode ? ['--mode', mode] : []), '--outDir', outDir, '--emptyOutDir', '--logLevel', 'error'];
}

const viteBin = (root: string) => path.join(root, 'node_modules', 'vite', 'bin', 'vite.js');

/**
 * Builds `cwd` into `outDir` with `root`'s Vite, or `page`'s module (`gif.page`). A missing or overrunning builder
 * fails the build; `timeoutMs` is only a hang limit.
 */
export function build({
  root,
  cwd,
  outDir,
  mode,
  settings,
  page,
  timeoutMs = 10 * 60_000,
}: {
  root: string;
  cwd: string;
  outDir: string;
  mode: string | undefined;
  settings: BuildSettings;
  page?: string;
  timeoutMs?: number;
}) {
  const which = cwd === root ? 'this working tree' : 'the base';
  console.log(`pr-gif: building ${which}${page ? ` with ${page}` : ''}`);
  const env = buildEnv(process.env, settings);
  const stdio: ['ignore', 'ignore', 'inherit'] = ['ignore', 'ignore', 'inherit'];
  if (!page) {
    execFileSync(process.execPath, buildArgs(viteBin(root), outDir, mode), { cwd, env, stdio });
    return;
  }
  // Absolute, so a name starting with `-` can't be read as Node's option.
  const module = path.resolve(cwd, page);
  if (!statSync(module, { throwIfNoEntry: false })?.isFile()) {
    throw new Error(`no ${page} in ${which}`);
  }
  mkdirSync(outDir, { recursive: true });
  try {
    execFileSync(process.execPath, [module, outDir], { cwd, env, stdio, timeout: timeoutMs });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ETIMEDOUT') {
      throw new Error(`${page} didn't finish building within ${timeoutMs / 1000} s`, {
        cause: error,
      });
    }
    throw error;
  }
}

/**
 * A port nothing is listening on, from the OS.
 */
export function freePort(host = '127.0.0.1'): Promise<number> {
  return new Promise((done, failed) => {
    const server = createServer();
    server.once('error', failed);
    server.listen(0, host, () => {
      const { port } = server.address() as AddressInfo;
      server.close(() => done(port));
    });
  });
}

/**
 * Whether `vite preview` output names an address on `port`, colour codes stripped (in CI they split port from
 * host). Matches the port, as Vite may rename the host.
 */
export function namesPort(printed: string, port: number) {
  return new RegExp(`\\bhttps?://[^\\s/]+:${port}/`).test(stripVTControlCharacters(printed));
}

/**
 * Serves `outDir` with `vite preview` on a free port (added to `servers`). Resolves once Vite prints its address
 * and the page answers. Rejects on exit or `timeoutMs`, a hang limit. Keeps reading output, so the pipe never
 * fills.
 */
export async function serve({
  root,
  outDir,
  host,
  servers,
  timeoutMs = 30_000,
}: {
  root: string;
  outDir: string;
  host: string;
  servers: ChildProcess[];
  timeoutMs?: number;
}) {
  const port = await freePort(host);
  const server = spawn(
    process.execPath,
    [viteBin(root), 'preview', '--outDir', outDir, '--port', String(port), '--strictPort', '--host', host],
    { cwd: root, stdio: ['ignore', 'pipe', 'inherit'] },
  );
  servers.push(server);
  const origin = `http://${host}:${port}`;
  await new Promise<void>((done, failed) => {
    let printed = '';
    const settle = (error?: Error) => {
      clearTimeout(hung);
      server.stdout.off('data', read);
      server.stdout.resume();
      server.off('exit', exited);
      server.off('error', settle);
      if (error) failed(error);
      else done();
    };
    const read = (chunk: string) => {
      printed += chunk;
      if (namesPort(printed, port)) settle();
    };
    const exited = (code: number | null, signal: NodeJS.Signals | null) =>
      settle(new Error(`vite preview exited with ${code ?? signal}`));
    const hung = setTimeout(
      () => settle(new Error(`vite preview didn't say it was listening on ${origin} within ${timeoutMs / 1000} s`)),
      timeoutMs,
    );
    server.stdout.setEncoding('utf8');
    server.stdout.on('data', read);
    server.once('exit', exited);
    server.once('error', settle);
  });
  const page = await fetch(origin);
  await page.body?.cancel();
  if (!page.ok) throw new Error(`vite preview answered ${page.status} on ${origin}`);
  return origin;
}

/**
 * Stops the servers serve started, and waits for them to go.
 */
export async function stopServers(servers: ChildProcess[]) {
  await Promise.all(
    servers.splice(0).map(
      (server) =>
        new Promise<void>((done) => {
          if (server.exitCode !== null || server.signalCode !== null) return done();
          server.once('exit', () => done());
          server.kill('SIGTERM');
        }),
    ),
  );
}
