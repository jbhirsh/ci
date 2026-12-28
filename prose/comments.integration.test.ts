import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { importOnly, runAsScript } from '../lib/test-script.ts';
import './comments.ts';

describe('what reads and finds', () => {
  it('runs as a command', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    const file = path.resolve(import.meta.dirname, 'comments.ts');
    expect(await importOnly(file)).toBeUndefined();
    expect(await runAsScript(file, ['prose/files.ts'], {})).toBe(0);
    expect(log.mock.calls).toEqual([['comments: nothing to fix.']]);
    log.mockRestore();
  });
});
