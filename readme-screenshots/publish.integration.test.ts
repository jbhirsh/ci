import { chmodSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it, vi } from 'vitest';
import { runAsScript } from '../lib/test-script.ts';
import { BASE, app } from './test-publish.ts';
import './publish.ts';

describe('publish.ts, run in this process', () => {
  const script = fileURLToPath(new URL('./publish.ts', import.meta.url));

  /** A folder with fake git and gh first on PATH, logging every call and what it read. */
  function fakeTools() {
    const bin = mkdtempSync(path.join(tmpdir(), 'bin-'));
    const log = path.join(bin, 'calls.log');
    const body = path.join(bin, 'body.txt');
    const sh = (name: string, text: string) => {
      writeFileSync(path.join(bin, name), `#!/bin/sh\n${text}\n`);
      chmodSync(path.join(bin, name), 0o755);
    };
    sh('git', `echo "git $@ in $PWD" >> '${log}'\ncase "$1" in rev-parse) echo ${BASE};; esac`);
    sh(
      'gh',
      `echo "gh $@ in $PWD" >> '${log}'
case "$2" in
  list) if grep -q 'gh pr create' '${log}'; then echo 12; fi;;
  create) cat > '${body}';;
esac`,
    );
    return { bin, log, body };
  }

  it('asks nothing of git and gh but whether a PR is open, when nothing was taken and none is', async () => {
    const { bin, log } = fakeTools();
    const root = app().root;
    const out = vi.spyOn(console, 'log').mockImplementation(() => {});
    try {
      const code = await runAsScript(script, [], {
        PATH: `${bin}:${process.env.PATH}`,
        APP_ROOT: root,
        GITHUB_REPOSITORY: 'o/r',
        CAPTURE: 'true',
      });
      expect(code).toBe(0);
      expect(out).toHaveBeenCalledWith('No open bot PR and nothing to replace.');
    } finally {
      out.mockRestore();
    }
    expect(readFileSync(log, 'utf8').trim().split('\n')).toEqual([
      expect.stringMatching(new RegExp(`^gh pr list .* in ${root}$`)),
    ]);
  });

  it('runs git and gh in the app’s checkout, hands gh the description on its input, and says what it did', async () => {
    const { bin, log, body } = fakeTools();
    const { root, shots } = app();
    const out = vi.spyOn(console, 'log').mockImplementation(() => {});
    try {
      await runAsScript(script, [], {
        PATH: `${bin}:${process.env.PATH}`,
        APP_ROOT: root,
        GITHUB_REPOSITORY: 'o/r',
        CAPTURE: 'true',
        CHANGED: 'map.png',
        SHOTS: shots,
      });
      expect(out).toHaveBeenCalledWith('Opened #12 with map.png.');
    } finally {
      out.mockRestore();
    }
    const calls = readFileSync(log, 'utf8').trim().split('\n');
    expect(calls.every((c) => c.endsWith(` in ${root}`))).toBe(true);
    expect(calls.at(-1)).toMatch(/^gh pr merge 12 --repo o\/r --auto --rebase in /);
    expect(readFileSync(body, 'utf8')).toContain('## Goal');
  });
});
