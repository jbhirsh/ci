import { writeFileSync } from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { committed } from '../lib/test-programs.ts';
import { runAsScript, stepOutputs } from '../lib/test-script.ts';
import { autofixSettings } from './settings.ts';

vi.mock('node:child_process', async () => (await import('../lib/test-programs.ts')).childProcess);

const app = (autofix: unknown) => committed({ '.github/ci.json': JSON.stringify({ autofix }) });

describe('autofixSettings', () => {
  it("takes the app's lists, the review checks defaulting to the CI ones", () => {
    const root = app({ ciFixChecks: ['`a`', '`b`'], cannotRun: ['E2E'] });
    expect(autofixSettings({ root, ref: 'origin/main' })).toEqual({
      ciFixChecks: ['`a`', '`b`'],
      reviewFixChecks: ['`a`', '`b`'],
      cannotRun: ['E2E'],
      exempt: {},
      advisor: null,
    });
    const both = app({ ciFixChecks: ['`a`'], reviewFixChecks: ['`make check`'] });
    expect(autofixSettings({ root: both }).reviewFixChecks).toEqual(['`make check`']);
  });
});

describe('the command line', () => {
  // Run in process, so Stryker sees its lines run (lib/test-script.ts).
  const script = path.join(import.meta.dirname, 'settings.ts');
  afterEach(() => {
    vi.restoreAllMocks();
  });
  const run = async (root: string, configRef: string) => {
    const out = stepOutputs();
    const env = { PATH: process.env.PATH, APP_ROOT: root, CONFIG_REF: configRef };
    const code = await runAsScript(script, [], { ...env, GITHUB_OUTPUT: out.file });
    return { code, outputs: out.read() };
  };

  it('writes the advisor as read from CONFIG_REF, or from the checkout without one', async () => {
    const root = app({ advisor: 'opus' });
    // The working tree differs from origin/main, so each run shows which it read.
    writeFileSync(path.join(root, '.github/ci.json'), '{"autofix": {}}');
    expect(await run(root, 'origin/main')).toEqual({ code: 0, outputs: { advisor: 'opus' } });
    expect(await run(root, '')).toEqual({ code: 0, outputs: { advisor: '' } });
  });
});
