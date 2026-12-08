// problems() on a results folder holding a file that is not a lint result: it names that state
// and goes on, instead of throwing from the cross-screen check and losing the message.

import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { problems, type Gate } from './gate.ts';

describe('problems: an unreadable result', () => {
  it('reports a state whose result file is not a lint result', () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'gate-unreadable-'));
    writeFileSync(path.join(dir, 'zz-lint.json'), '{}');
    const gate = { page: 'p', kind: 'build', round: 1, published: 0, stamps: {}, rounds: [] };
    const found = problems(dir, gate as unknown as Gate, 'build');
    expect(found).toHaveLength(1);
    expect(found[0]).toMatch(/^zz: .*is not a layout lint result/);
  });
});
