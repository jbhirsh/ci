import { afterEach, describe, expect, it, vi } from 'vitest';
import { importOnly, runAsScript } from '../lib/test-script.ts';
import './cancel.ts';

const REPO = 'jbhirsh/BoardGames';
const OLD = 'b'.repeat(40);
const ENV = { REPO, PR: '7', BEFORE: OLD, GITHUB_RUN_ID: '100' };

afterEach(() => {
  vi.restoreAllMocks();
});

describe('main', () => {
  it('runs as a script, and not on import', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    await importOnly('cancel-older/cancel.ts');
    expect(log).not.toHaveBeenCalled();
    await runAsScript('cancel-older/cancel.ts', [], { ...ENV, PATH: '' });
    expect(log).toHaveBeenCalledWith(expect.stringContaining('::notice::cancel-older:'));
  });
});
