// readSections orders by job list, then name, whatever the directory order.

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

const { readSections } = await import('./comment.ts');

describe('readSections order', () => {
  it('puts the listed jobs first in their order, then the others by name', () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'sections-'));
    for (const job of ['d', 'b', 'c', 'a', 'e']) {
      mkdirSync(path.join(dir, `job-summary-${job}`));
      writeFileSync(path.join(dir, `job-summary-${job}`, 'section.md'), job);
    }
    const order = new Map([
      ['e', 0],
      ['c', 1],
    ]);
    expect(readSections(dir, order, 'W', 'sha').map((s) => s.job)).toEqual(['e', 'c', 'a', 'b', 'd']);
  });
});
