// cli.ts's command line, run in this process (lib/test-script.ts) as `node cli.ts …args`
// would: it hands main the arguments after the script and exits 1 with the
// reason when main fails. cli.entry.test.ts keeps the child-process check.

import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { runAsScript } from '../lib/test-script.ts';

const ENTRY = fileURLToPath(new URL('./cli.ts', import.meta.url));

afterEach(() => vi.restoreAllMocks());

describe('cli.ts as a script', () => {
  it('runs main on the arguments after the script, and fails with its message and exit code 1', async () => {
    const app = mkdtempSync(path.join(tmpdir(), 'gif-script-'));
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    expect(await runAsScript(ENTRY, [], { APP_ROOT: app })).toBe(1);
    const said = error.mock.calls.map((c) => String(c[0])).join('\n');
    expect(said).toContain('one scenario, please');
    expect(said).toContain('usage: gif <scenario>');
    error.mockClear();
    expect(await runAsScript(ENTRY, ['flow.ts', '--nope'], { APP_ROOT: app })).toBe(1);
    expect(error.mock.calls.map((c) => String(c[0])).join('\n')).toContain(
      "Unknown option '--nope'",
    );
  });
});
