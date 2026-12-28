import { chmodSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { realIo } from './flow.ts';
import { parseSteps } from './steps.ts';

describe('command', () => {
  it('has real dependencies: gh, the rules file next to it, and the flow folder', () => {
    const dir = mkdtempSync(join(tmpdir(), 'real-'));
    process.env.FLOW_DIR = dir;
    const bin = join(dir, 'bin');
    mkdirSync(bin);
    writeFileSync(join(bin, 'gh'), '#!/bin/sh\necho \'[{"body":"x"}]\'\n');
    chmodSync(join(bin, 'gh'), 0o755);
    const path = process.env.PATH;
    process.env.PATH = `${bin}:${path}`;
    try {
      const real = realIo();
      expect(real.dir).toBe(dir);
      expect(real.gh('x')).toEqual([{ body: 'x' }]);
      expect(parseSteps(real.rules())).toHaveLength(13);
    } finally {
      process.env.PATH = path;
      delete process.env.FLOW_DIR;
    }
  });
});
