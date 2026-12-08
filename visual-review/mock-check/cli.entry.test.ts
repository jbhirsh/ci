// cli.ts as the command `node visual-review/mock-check/cli.ts pairs.json [out dir]`: what it
// prints, and the exit code each way it ends with, run in this process (lib/test-script.ts) with
// `process.exit` stood in for by a throw.

import { mkdtempSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { runAsScript } from '../../lib/test-script.ts';
import { testPng } from '../../lib/test-pixels.ts';

const CLI = fileURLToPath(new URL('./cli.ts', import.meta.url));

afterEach(() => vi.restoreAllMocks());

/** Runs the command; returns what it printed and the codes it asked to exit with. */
async function command(args: string[]) {
  const out: string[] = [];
  const err: string[] = [];
  vi.spyOn(console, 'log').mockImplementation((line) => void out.push(String(line)));
  vi.spyOn(console, 'error').mockImplementation((line) => void err.push(String(line)));
  const exit = vi.spyOn(process, 'exit').mockImplementation((code) => {
    throw new Error(`exit ${code}`);
  });
  await runAsScript(CLI, args, {}).catch(() => {});
  return { out, err, exits: exit.mock.calls.map(([code]) => code) };
}

describe('cli.ts as a command', () => {
  it('says how to use it, and exits 2, when given no pairs file', async () => {
    const run = await command([]);
    expect(run.exits).toEqual([2]);
    expect(run.err).toEqual(['usage: node visual-review/mock-check/cli.ts pairs.json [out dir]']);
    expect(run.out).toEqual([]);
  });

  it('says what is wrong with a pairs file it cannot read, and exits 2', async () => {
    const run = await command([path.join(mkdtempSync(path.join(tmpdir(), 'cli-')), 'none.json')]);
    expect(run.exits[0]).toBe(2);
    expect(run.err[0]).toContain('ENOENT');
    expect(run.err.join('\n')).not.toContain('a dependency is missing');
  });

  const pairs = (checklist: string, heights: [number, number]) => {
    const dir = mkdtempSync(path.join(tmpdir(), 'cli-'));
    writeFileSync(path.join(dir, 'm.png'), testPng(20, heights[0]));
    writeFileSync(path.join(dir, 'b.png'), testPng(20, heights[1]));
    writeFileSync(path.join(dir, 'c.json'), checklist);
    const screen = { width: 402, height: 100, items: [] };
    writeFileSync(
      path.join(dir, 'l.json'),
      JSON.stringify({
        name: 'normal',
        findings: [],
        checked: 1,
        build: screen,
        mock: screen,
        buildFile: 'b.png',
        mockFile: 'm.png',
      }),
    );
    writeFileSync(
      path.join(dir, 'pairs.json'),
      JSON.stringify({
        states: ['normal'],
        pairs: [
          { state: 'normal', mock: 'm.png', build: 'b.png', checklist: 'c.json', lint: 'l.json' },
        ],
      }),
    );
    return dir;
  };

  it('prints the report, exits 1 for a failing run and writes beside the file by default', async () => {
    const dir = pairs('[]', [100, 150]);
    const run = await command([path.join(dir, 'pairs.json')]);
    expect(run.err).toEqual([]);
    expect(run.out.join('\n')).toContain('FAILED: fix the above, then run it again');
    expect(run.exits[0]).toBe(1);
    expect(readFileSync(path.join(dir, 'compare', 'result.json'), 'utf8')).toContain('"ok": false');
  });

  it('writes to the folder it is given as a second argument', async () => {
    const dir = pairs('[]', [100, 150]);
    const out = path.join(dir, 'elsewhere');
    await command([path.join(dir, 'pairs.json'), out]);
    expect(readFileSync(path.join(out, 'result.json'), 'utf8')).toContain('"ok": false');
  });

  it('exits 0 and prints the hash for a pair that passes, with a reviewer’s list', async () => {
    const dir = pairs(JSON.stringify([{ name: 'all', y: 0, h: 100, status: 'match' }]), [100, 100]);
    const spec = JSON.parse(readFileSync(path.join(dir, 'pairs.json'), 'utf8'));
    spec.pairs[0].reviewer = 'c.json';
    writeFileSync(path.join(dir, 'pairs.json'), JSON.stringify(spec));
    const run = await command([path.join(dir, 'pairs.json')]);
    expect(run.out.join('\n')).toMatch(/^PASS compare [0-9a-f]{12}$/m);
    expect(run.exits[0]).toBe(0);
  });

  it('runs when started through a symlink to it, instead of silently doing nothing', () => {
    const link = path.join(mkdtempSync(path.join(tmpdir(), 'cli-link-')), 'cli.ts');
    symlinkSync(CLI, link);
    const run = spawnSync(process.execPath, [link], { encoding: 'utf8' });
    expect(run.stderr).toContain('usage: node visual-review/mock-check/cli.ts');
    expect(run.status).toBe(2);
  });
});
