// The lint over all of this repo's own actions and workflows, which its command always reads.

import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { runAsScript } from '../lib/test-script.ts';
import { main } from './actions.ts';

describe('main', () => {
  it('finds no problem in this repo', () => {
    expect(main(path.dirname(import.meta.dirname), null)).toEqual([]);
  });
});

describe('the command line', () => {
  afterEach(() => vi.restoreAllMocks());
  const file = new URL('./actions.ts', import.meta.url).pathname;
  const run = async (args: string[]) => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    const code = await runAsScript(file, args, {});
    return { code, log: log.mock.calls.flat(), error: error.mock.calls.flat() };
  };

  it('says there is no problem, and exits 0, for this repo', async () => {
    expect(await run([])).toEqual({ code: 0, log: ['actions: no problems'], error: [] });
  });
  it('lints the app it is given with --app, printing each problem and exiting 1', async () => {
    const app = mkdtempSync(path.join(tmpdir(), 'app-'));
    mkdirSync(path.join(app, '.github', 'workflows'), { recursive: true });
    writeFileSync(
      path.join(app, '.github', 'workflows', 'ci.yml'),
      'jobs:\n  a:\n    steps:\n      - uses: jbhirsh/ci/commits@main\n        with:\n          nope: 1\n',
    );
    expect(await run(['--app', app])).toEqual({
      code: 1,
      log: ['actions: 1 problem(s)'],
      error: ['.github/workflows/ci.yml: job a step 1: passes undeclared input nope'],
    });
  });
});

describe('actions.ts as a command', () => {
  it('lints this repo and an app with no workflow', async () => {
    vi.resetModules();
    vi.doMock('../lib/entry.ts', () => ({ isMain: () => true }));
    const argv = process.argv;
    process.argv = ['node', 'actions.ts', '--app', 'lint/fixtures'];
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    await import('./actions.ts');
    expect(log).toHaveBeenCalledWith('actions: no problems');
    process.argv = argv;
    process.exitCode = 0;
    log.mockRestore();
    vi.doUnmock('../lib/entry.ts');
  });
});
