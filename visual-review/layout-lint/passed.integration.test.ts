// @vitest-environment node
// passed.ts run as a command: `fetch` runs gh.
import { chmodSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { runAsScript } from '../../lib/test-script.ts';
import { tree } from './test-passed.ts';
import './passed.ts';

describe('passed.ts as a command', () => {
  const file = 'visual-review/layout-lint/passed.ts';

  it('fetches with this process’s environment, running gh', async () => {
    const artifacts = JSON.stringify({ artifacts: [] });
    const bin = tree({ gh: `#!/bin/sh\necho '${artifacts}'\n` });
    chmodSync(path.join(bin, 'gh'), 0o755);
    const said = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const env = { GITHUB_REPOSITORY: 'o/r', DEFAULT_BRANCH: 'main', RUNNER_TEMP: bin, GITHUB_ENV: path.join(bin, 'e') };
    expect(await runAsScript(file, ['fetch'], { ...env, PATH: bin })).toBe(0);
    expect(said).toHaveBeenCalledWith('no run of main kept a list, so the layout lint checks every screen');
    said.mockRestore();
  });
});
