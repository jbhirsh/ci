// Vitest setup file giving each test file its own temp directory, removed
// after. Without it, Stryker sweeps filled /tmp and broke git (ci#157). A child
// with its own env needs TMPDIR; a killed worker leaves it.

import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll } from 'vitest';

const outside = tmpdir();
const mine = mkdtempSync(path.join(outside, 'ci-test-'));
process.env.TMPDIR = mine;

const remove = () => {
  // Off again, so a worker running many files (isolate off) holds one.
  process.off('exit', remove);
  process.env.TMPDIR = outside;
  rmSync(mine, { recursive: true, force: true });
};
process.once('exit', remove);
afterAll(remove);
