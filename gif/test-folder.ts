// What gif's workflow test helpers share.

import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

export const GIF = 'GIF89a…';

/** A temp folder, named from `prefix`, holding `files` (path → content). */
export function folderOf(prefix: string, files: Record<string, string>) {
  const root = mkdtempSync(path.join(tmpdir(), prefix));
  for (const [file, content] of Object.entries(files)) {
    mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
    writeFileSync(path.join(root, file), content);
  }
  return root;
}
