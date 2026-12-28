// What the unit and integration tests of selftests share.

import { copyFileSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));

export const made: string[] = [];

/**
 * A checkout holding these files (empty), and lib/selftests.ts itself.
 */
export function checkout(files: string[]) {
  const dir = mkdtempSync(path.join(tmpdir(), 'selftests-'));
  made.push(dir);
  for (const file of files) {
    mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
    writeFileSync(path.join(dir, file), '');
  }
  mkdirSync(path.join(dir, 'lib'), { recursive: true });
  copyFileSync(path.join(root, 'lib', 'selftests.ts'), path.join(dir, 'lib', 'selftests.ts'));
  copyFileSync(path.join(root, 'lib', 'entry.ts'), path.join(dir, 'lib', 'entry.ts'));
  return dir;
}
