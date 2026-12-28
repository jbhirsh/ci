import { spawnSync } from 'node:child_process';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';

vi.setConfig({ testTimeout: 60_000 });

const dirOf = () => mkdtempSync(path.join(tmpdir(), 'cli-more-'));

describe('node cli.ts, as a process', () => {
  const cli = path.join(import.meta.dirname, 'cli.ts');
  it('exits 2 with the usage when it is given nothing to do', () => {
    const r = spawnSync(process.execPath, [cli], { encoding: 'utf8' });
    expect(r.status).toBe(2);
    expect(r.stderr).toContain('usage: see the header of');
  });
  it('exits 2 with the reason when the command fails', () => {
    const r = spawnSync(process.execPath, [cli, 'coverage', path.join(dirOf(), 'none.json')], {
      encoding: 'utf8',
    });
    expect(r.status).toBe(2);
    expect(r.stderr).toContain('none.json');
  });
});
