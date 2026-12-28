import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { commandIn } from './reuse.ts';

describe('commandIn', () => {
  it('runs in the folder and answers what was printed', () => {
    const root = mkdtempSync(path.join(tmpdir(), 'reuse-cwd-'));
    writeFileSync(path.join(root, 'here'), 'yes');
    const print = "process.stdout.write(require('node:fs').readFileSync('here','utf8'))";
    expect(commandIn(root)(process.execPath, ['-e', print])).toBe('yes');
  });
});
