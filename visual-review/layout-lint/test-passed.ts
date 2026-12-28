// What the unit and integration tests of passed share.

import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

/** A folder holding these files. */
export const tree = (files: Record<string, string>) => {
  const root = mkdtempSync(path.join(tmpdir(), 'pa-'));
  for (const [name, text] of Object.entries(files)) {
    mkdirSync(path.dirname(path.join(root, name)), { recursive: true });
    writeFileSync(path.join(root, name), text);
  }
  return root;
};
