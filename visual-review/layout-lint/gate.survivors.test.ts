// gate.ts: what a page of each kind refuses for the same component that looks different from
// screen to screen, the order states are read in, and the little questions a caller asks of a gate.

import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { gateOf, hasGate, problems, stamp, stateRound, writeGate } from './gate.ts';
import type { Gate } from './gate.ts';
import { lintState } from './state.ts';
import type { capture } from './capture.ts';
import type { Item } from './types.ts';

const item = (w: number): Item => ({
  id: 'a',
  key: 'a',
  label: 'a',
  kind: 'control',
  box: { x: 0, y: 0, w, h: 50 },
});
const grab = (w: number) =>
  (async (url: string) => ({
    screen: { width: 402, height: 300, items: [item(w)] },
    png: Buffer.from(url),
  })) as unknown as typeof capture;
const dir = () => mkdtempSync(path.join(tmpdir(), 'gate-s-'));

/** A directory of build results, one state for each width given, in the order given. */
async function built(widths: Record<string, number>) {
  const out = dir();
  for (const [name, w] of Object.entries(widths))
    await lintState({ name, out, url: 'build' }, grab(w));
  return { out, g: stamp(out) };
}

describe('problems: the same thing on other screens', () => {
  it('names the screen whose component differs from the rest, on a page of builds', async () => {
    const { out, g } = await built({ a: 100, b: 100, c: 200 });
    expect(problems(out, g, 'build')).toEqual(['c: 1 unlike the same thing on the other screens']);
    expect(problems(out, g, 'screens')).toContain(
      'c: 1 unlike the same thing on the other screens',
    );
  });

  it('leaves it to a page of mocks, which holds alternatives, and to a page asked for no open findings', async () => {
    const { out, g } = await built({ a: 100, b: 100, c: 200 });
    expect(problems(out, g, 'mock').join()).not.toContain('unlike');
    expect(problems(out, g, 'build', false)).toEqual([]);
  });

  it('says nothing when the screens agree', async () => {
    const { out, g } = await built({ a: 100, b: 100, c: 100 });
    expect(problems(out, g, 'build')).toEqual([]);
  });
});

describe('problems: the order of states', () => {
  it('lists states by name, whatever order their results were written in', async () => {
    const widths: Record<string, number> = {};
    for (const n of ['m', 'a', 'z', 'c', 'x', 'e', 'q', 'b']) widths[n] = 100;
    const { out } = await built(widths);
    const g: Gate = { ...gateOf(out), stamps: {} };
    expect(problems(out, g, 'build').map((p) => p.split(':')[0])).toEqual([
      'a',
      'b',
      'c',
      'e',
      'm',
      'q',
      'x',
      'z',
    ]);
  });
});

describe('stateRound and hasGate', () => {
  it('counts a round for a state when any of its comments was about it', () => {
    const g = {
      rounds: [
        {
          n: 1,
          threads: 2,
          comments: [
            { state: 'a', text: 't', outcome: 'no-rule', note: 'n' },
            { state: 'b', text: 't', outcome: 'no-rule', note: 'n' },
          ],
        },
        { n: 2, threads: 1, comments: [{ state: 'b', text: 't', outcome: 'no-rule', note: 'n' }] },
      ],
    } as unknown as Gate;
    expect(stateRound(g, 'a')).toBe(2);
    expect(stateRound(g, 'b')).toBe(3);
    expect(stateRound(g, 'c')).toBe(1);
  });

  it('knows a directory has a gate once one is written', () => {
    const out = dir();
    expect(hasGate(out)).toBe(false);
    writeGate(out, gateOf(out));
    expect(hasGate(out)).toBe(true);
  });
});
