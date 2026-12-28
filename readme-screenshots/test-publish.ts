// What the unit and integration tests of publish share.

import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

export const BASE = 'a'.repeat(40);

export function app() {
  const root = mkdtempSync(path.join(tmpdir(), 'publish-'));
  mkdirSync(path.join(root, 'docs', 'screenshots'), { recursive: true });
  const shots = mkdtempSync(path.join(tmpdir(), 'shots-'));
  writeFileSync(path.join(shots, 'map.png'), 'new map');
  return { root, shots };
}
