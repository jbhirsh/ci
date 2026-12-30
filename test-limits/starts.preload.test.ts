import { existsSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

// no real program: the preload wraps this stand-in
const fake = vi.hoisted(() => {
  const calls: Record<string, (program: string) => unknown> = {};
  return { calls, synced: vi.fn() };
});
vi.mock('node:child_process', () => ({ default: fake.calls }));
vi.mock('node:module', () => ({ syncBuiltinESMExports: fake.synced }));

const names = ['spawn', 'spawnSync', 'exec', 'execSync', 'execFile', 'execFileSync', 'fork'];
const global = globalThis as { __vitest_worker__?: { filepath?: string } };

async function preload(out: string) {
  for (const name of names) fake.calls[name] = () => name;
  fake.synced.mockClear();
  vi.stubEnv('TEST_STARTS', out);
  vi.resetModules();
  await import('./starts.ts');
}

afterEach(() => vi.unstubAllEnvs());

describe('the preload', () => {
  it('records each start under the test file, and tells `import { spawn }`', async () => {
    const out = path.join(tmpdir(), 'preload.jsonl');
    await preload(out);
    expect(fake.calls.spawn('git')).toBe('spawn');
    const file = global.__vitest_worker__?.filepath;
    expect(readFileSync(out, 'utf8')).toBe(`${JSON.stringify({ file, program: 'git' })}\n`);
    expect(fake.synced).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['outside a worker', undefined],
    ['in a worker with no file yet', {}],
  ])('records nothing %s', async (name, worker) => {
    const out = path.join(tmpdir(), `${name}.jsonl`);
    await preload(out);
    const real = global.__vitest_worker__;
    global.__vitest_worker__ = worker;
    try {
      expect(fake.calls.spawn('git')).toBe('spawn');
    } finally {
      global.__vitest_worker__ = real;
    }
    expect(existsSync(out)).toBe(false);
  });

  it('wraps nothing in a run that asks for no record', async () => {
    await preload('');
    expect(fake.synced).not.toHaveBeenCalled();
  });
});
