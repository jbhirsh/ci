import { afterEach, describe, expect, it, vi } from 'vitest';
import { importOnly, runAsScript } from '../lib/test-script.ts';
import './replaced.ts';

const REPO = 'jbhirsh/BoardGames';
const ENV = { REPO, WORKFLOW: 'visual-shots.yml', BRANCH: 'claude/a&b', PR: '7' };

afterEach(() => {
  vi.restoreAllMocks();
});

describe('main', () => {
  it('runs as a script, and not on import', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    await importOnly('visual-shots/replaced.ts');
    expect(log).not.toHaveBeenCalled();
    await runAsScript('visual-shots/replaced.ts', [], { ...ENV, PATH: '' });
    expect(log).toHaveBeenCalledWith(expect.stringContaining('::notice::visual-shots/replaced:'));
  });
});
