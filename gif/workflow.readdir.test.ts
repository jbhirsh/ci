// collectGifs sorts folders even if the file system doesn't: readdirSync
// answers in reverse.

import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';

vi.mock('node:fs', async (original) => {
  const real = await original<typeof import('node:fs')>();
  return {
    ...real,
    readdirSync: ((...args: Parameters<typeof real.readdirSync>) => {
      const found = real.readdirSync(...args);
      return Array.isArray(found) ? [...found].sort().reverse() : found;
    }) as typeof real.readdirSync,
  };
});

const { collectGifs } = await import('./workflow.ts');

describe('collectGifs', () => {
  it('lists the folders sorted, whatever order the directory hands them over in', () => {
    const root = mkdtempSync(path.join(tmpdir(), 'pr-gif-readdir-'));
    for (const name of ['a', 'b', 'c']) {
      mkdirSync(path.join(root, 'pr-gif', name), { recursive: true });
      writeFileSync(path.join(root, 'pr-gif', name, `${name}-after.gif`), 'GIF89a…');
    }
    expect(collectGifs(root).map((s) => s.name)).toEqual(['a', 'b', 'c']);
  });
});
