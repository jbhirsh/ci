// The hook as a command: stdin in, the verdict's message on stderr, its code as the exit status, and
// its line in the log.
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { importOnly, runAsScript } from '../../lib/test-script.ts';

let stdin: string | Error = '';

vi.mock('node:fs', async (importOriginal) => {
  const real = await importOriginal<typeof import('node:fs')>();
  const readFileSync = ((file: unknown, ...rest: unknown[]) => {
    if (file !== 0) return (real.readFileSync as (...a: unknown[]) => unknown)(file, ...rest);
    if (stdin instanceof Error) throw stdin;
    return stdin;
  }) as typeof real.readFileSync;
  return { ...real, readFileSync, default: { ...real, readFileSync } };
});

const hook = path.resolve(import.meta.dirname, 'gate-hook.ts');

async function run(input: string | Error) {
  stdin = input;
  const log = path.join(mkdtempSync(path.join(tmpdir(), 'hooks-')), 'p.log');
  const err = vi.spyOn(console, 'error').mockImplementation(() => undefined);
  const code = await runAsScript(hook, [], {
    LAYOUT_LINT_PUBLISH_LOG: log,
    CLAUDE_SESSION_ID: 'sx',
  });
  const said = err.mock.calls.map((c) => String(c[0]));
  err.mockRestore();
  let logged = '';
  try {
    logged = readFileSync(log, 'utf8');
  } catch {
    // nothing was logged
  }
  return { code, said, logged };
}

afterEach(() => vi.restoreAllMocks());

describe('gate-hook as a command', () => {
  it('stays quiet for a call it has nothing to say about', async () => {
    expect(await run('not json')).toEqual({ code: 0, said: [], logged: '' });
  });

  it('prints a hold, logs it and exits 2', async () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'hooks-page-'));
    const file = path.join(dir, 'index.html');
    writeFileSync(file, '<meta name="layout-lint-review" content="abc">');
    const r = await run(JSON.stringify({ tool_name: 'Artifact', tool_input: { file_path: file } }));
    expect(r.code).toBe(2);
    expect(r.said).toHaveLength(1);
    expect(r.said[0]).toMatch(/^Publish held: no gate\.json beside it names this page/);
    expect(r.logged).toMatch(/Z sx abc blocked no gate\.json beside it names this page\n$/);
  });

  it('says it was skipped when stdin cannot be read, and exits 0', async () => {
    const r = await run(new Error('no stdin'));
    expect(r.code).toBe(0);
    expect(r.said).toEqual(['artifact hook skipped: no stdin']);
    expect(r.logged).toBe('');
  });

  it('runs nothing when it is only imported', async () => {
    stdin = JSON.stringify({ tool_name: 'Artifact', tool_input: { file_path: '/none.html' } });
    const err = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    stdin = new Error('would be read');
    expect(await importOnly(hook)).toBeUndefined();
    expect(err).not.toHaveBeenCalled();
  });
});
