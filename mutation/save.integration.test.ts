import { spawn } from 'node:child_process';
import { chmodSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { once } from 'node:events';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';
import { writeFiles } from './test-repo.ts';

type Step = { id?: string; run?: string };
const { runs } = parse(readFileSync(new URL('./action.yml', import.meta.url), 'utf8')) as { runs: { steps: Step[] } };

describe('a canceled run', () => {
  // The runner starts a step as `bash -e <file>`, and signals that process alone.
  it("reaches Stryker with GitHub's signal", async () => {
    const app = mkdtempSync(path.join(tmpdir(), 'app-'));
    const stryker = path.join(app, 'node_modules/.bin/stryker');
    writeFiles(app, {
      'node_modules/.bin/stryker':
        "#!/usr/bin/env bash\ntrap 'echo interrupted; exit 130' INT\necho ready\nwhile :; do sleep 0.01; done\n",
    });
    chmodSync(stryker, 0o755);
    const script = path.join(app, 'step.sh');
    writeFileSync(script, runs.steps.find(({ id }) => id === 'stryker')!.run!);
    const step = spawn('bash', ['--noprofile', '--norc', '-e', '-o', 'pipefail', script], { cwd: app });
    let output = '';
    step.stdout.on('data', (chunk: Buffer) => {
      output += chunk.toString();
      if (output === 'ready\n') step.kill('SIGINT');
    });
    const [code] = (await once(step, 'close')) as [number];
    expect([code, output]).toEqual([130, 'ready\ninterrupted\n']);
  });
});
