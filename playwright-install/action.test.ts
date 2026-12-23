import { spawnSync } from 'node:child_process';
import { chmodSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';

const action: { runs: { steps: { name?: string; run?: string }[] } } = parse(
  readFileSync(new URL('./action.yml', import.meta.url), 'utf8'),
);
const install = action.runs.steps.find((step) => step.name === 'Install the browsers and their system libraries')!.run!;

/**
 * Runs the install step with stand-ins on PATH, and answers what they were asked, in order. `timeout`
 * cuts the first `cut` attempts, and `pgrep` finds a running dpkg when `installing`. `sudo` only notes
 * the command, so nothing here touches the machine's apt.
 */
function run({ cut, installing = false }: { cut: number; installing?: boolean }) {
  const bin = mkdtempSync(path.join(tmpdir(), 'playwright-install-'));
  const calls = path.join(bin, 'calls');
  const stubs = {
    sudo: 'cat > /dev/null 2>&1; [ "$1" = pkill ] && echo "$*" >> "$CALLS"; exit 0',
    timeout: `echo attempt >> "$CALLS"; [ "$(grep -c '^attempt' "$CALLS")" -le ${cut} ] && exit 124; exit 0`,
    pgrep: `exit ${installing ? 0 : 1}`,
  };
  for (const [name, body] of Object.entries(stubs)) {
    writeFileSync(path.join(bin, name), `#!/bin/sh\n${body}\n`);
    chmodSync(path.join(bin, name), 0o755);
  }
  writeFileSync(calls, '');
  // As the runner runs a `shell: bash` step.
  const { status } = spawnSync('bash', ['--noprofile', '--norc', '-eo', 'pipefail', '-c', install], {
    env: { PATH: `${bin}:${process.env.PATH}`, CALLS: calls, LIMIT: '1', BROWSERS: 'webkit', TMPDIR: tmpdir() },
    input: '',
  });
  return { status, calls: readFileSync(calls, 'utf8').trim().split('\n') };
}

describe('the install step', () => {
  it('runs one attempt when it finishes, stopping nothing', () => {
    expect(run({ cut: 0 })).toEqual({ status: 0, calls: ['attempt'] });
  });

  it('stops the apt-get a cut attempt left running before it tries again', () => {
    expect(run({ cut: 1 })).toEqual({ status: 0, calls: ['attempt', 'pkill -INT -x apt-get', 'attempt'] });
  });

  it('leaves an apt-get that is already installing to finish', () => {
    expect(run({ cut: 1, installing: true })).toEqual({ status: 0, calls: ['attempt', 'attempt'] });
  });

  it('fails when the second attempt is cut too', () => {
    expect(run({ cut: 2 }).status).toBe(124);
  });
});
