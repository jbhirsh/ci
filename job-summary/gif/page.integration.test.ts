import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { buildModel } from '../model.ts';
import { report } from '../report.ts';
import { fixture } from './fixture.ts';

const script = fileURLToPath(new URL('./page.ts', import.meta.url));

describe('page.ts', () => {
  it('builds into the folder it is given, as the GIF tool runs it', () => {
    const out = mkdtempSync(path.join(tmpdir(), 'gif-page-'));
    execFileSync(process.execPath, [script, out], { stdio: 'ignore' });
    expect(readFileSync(path.join(out, 'index.html'), 'utf8')).toBe(report(buildModel(fixture())));
  });

  it('fails, saying how to run it, with no folder', () => {
    const run = spawnSync(process.execPath, [script], { encoding: 'utf8' });
    expect(run.status).toBe(1);
    expect(run.stderr).toMatch(/usage: node job-summary\/gif\/page\.ts <out folder>/);
  });
});
