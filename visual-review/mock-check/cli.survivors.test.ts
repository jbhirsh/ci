// cli.ts's hash follows the plan's state order and the author's checklist as written; a
// non-filename reviewer is refused.

import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { PIXELS } from '../../lib/pixels.ts';
import { testPng } from '../../lib/test-pixels.ts';
import { run } from './cli.ts';

const list = JSON.stringify([{ name: 'all', y: 0, h: 100, status: 'match' }]);
const screen = { width: 402, height: 100, items: [] };

/** A directory with a passing pair for each state, and a pairs file naming them in the order given. */
function plan(states: string[], pairOrder: string[], authorText = list) {
  const dir = mkdtempSync(path.join(tmpdir(), 'cli-s-'));
  writeFileSync(path.join(dir, 'm.png'), testPng(20, 100));
  writeFileSync(path.join(dir, 'b.png'), testPng(20, 100));
  writeFileSync(path.join(dir, 'c.json'), authorText);
  writeFileSync(path.join(dir, 'r.json'), list);
  for (const name of states)
    writeFileSync(
      path.join(dir, `${name}-lint.json`),
      JSON.stringify({
        name,
        findings: [],
        checked: 1,
        build: screen,
        mock: screen,
        buildFile: 'b.png',
        mockFile: 'm.png',
      }),
    );
  const file = path.join(dir, 'pairs.json');
  writeFileSync(
    file,
    JSON.stringify({
      states,
      pairs: pairOrder.map((state) => ({
        state,
        mock: 'm.png',
        build: 'b.png',
        checklist: 'c.json',
        lint: `${state}-lint.json`,
        reviewer: 'r.json',
      })),
    }),
  );
  return { dir, file, out: path.join(dir, 'out') };
}

const hashOf = (p: { file: string; out: string }) => run(p.file, p.out, PIXELS).hash;

describe('the hash of a pairs file', () => {
  it('is the same for the same plan', () => {
    const one = hashOf(plan(['a', 'b'], ['a', 'b']));
    expect(one).toMatch(/^[0-9a-f]{12}$/);
    expect(hashOf(plan(['a', 'b'], ['a', 'b']))).toBe(one);
  });
  it('follows the order of its states', () => {
    const swapped = hashOf(plan(['b', 'a'], ['a', 'b']));
    expect(swapped).toMatch(/^[0-9a-f]{12}$/);
    expect(swapped).not.toBe(hashOf(plan(['a', 'b'], ['a', 'b'])));
  });

  it('follows the author’s checklist as written, though it says the same', () => {
    const plain = hashOf(plan(['a'], ['a']));
    const spaced = hashOf(plan(['a'], ['a'], JSON.stringify(JSON.parse(list), null, 1)));
    expect(spaced).toMatch(/^[0-9a-f]{12}$/);
    expect(spaced).not.toBe(plain);
  });
});

describe('a pairs file’s reviewer', () => {
  it('must be a file name', () => {
    const p = plan(['a'], ['a']);
    const spec = {
      states: ['a'],
      pairs: [{ state: 'a', mock: 'm', build: 'b', checklist: 'c', lint: 'l', reviewer: 5 }],
    };
    writeFileSync(p.file, JSON.stringify(spec));
    expect(() => run(p.file, p.out, PIXELS)).toThrow('"reviewer" is a file name');
    spec.pairs[0].reviewer = undefined as unknown as number;
    writeFileSync(p.file, JSON.stringify(spec));
    expect(() => run(p.file, p.out, PIXELS)).toThrow(/ENOENT/);
  });

  it('is named in the message about a pair that is null', () => {
    const p = plan(['a'], ['a']);
    writeFileSync(p.file, JSON.stringify({ states: ['a'], pairs: [null] }));
    expect(() => run(p.file, p.out, PIXELS)).toThrow('every pair needs "state"');
  });
});
