// A result's stressed screens are read back like its others: the shape is checked, a bad one named (ci#317).
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { readResult } from './result.ts';

const screen = { width: 10, height: 10, items: [] };
const write = (extra: Record<string, unknown>) => {
  const f = path.join(mkdtempSync(path.join(tmpdir(), 'rs-')), 'x-lint.json');
  writeFileSync(
    f,
    JSON.stringify({ name: 'x', checked: 1, build: screen, buildFile: 'b.png', ...extra }),
  );
  return f;
};

describe('readResult with stressed screens', () => {
  it('reads them back, with or without a mock', () => {
    const stress = [
      { condition: 'text at 200%', build: screen },
      { condition: 'a 320px screen', build: screen, mock: screen },
      { condition: 'a long name', build: screen, before: screen },
    ];
    expect(readResult(write({ stress })).stress).toEqual(stress);
    expect(readResult(write({})).stress).toBeUndefined();
  });

  it('names a stress entry that is not a condition with a screen', () => {
    for (const stress of [
      'x',
      [{ build: screen }],
      [{ condition: 'c' }],
      [{ condition: 'c', build: screen, mock: { width: 1 } }],
      [{ condition: 'c', build: screen, before: { width: 1 } }],
      [{ condition: 'c', build: screen }, { build: screen }],
      [{ condition: 'c', build: screen }, null],
    ])
      expect(() => readResult(write({ stress }))).toThrow('(stress)');
  });
});
