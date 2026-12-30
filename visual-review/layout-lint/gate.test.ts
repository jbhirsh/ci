import { quickPng } from '../../lib/test-pixels.ts';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { gateOf, problems, readGate, stamp, startRound, stateRound, writeGate } from './gate.ts';
import { lintState } from './state.ts';
import type { capture } from './capture.ts';
import type { Item } from './types.ts';
import type { Json } from '../../lib/test-json.ts';

const item = (over: Partial<Item> = {}): Item => ({
  id: 'a',
  key: 'a',
  label: 'a',
  kind: 'control',
  box: { x: 0, y: 0, w: 100, h: 50 },
  ...over,
});
const screen = (items: Item[]) => ({ width: 402, height: 300, items });
const grab = (build: Item[], mock: Item[]) =>
  ((url: string) =>
    Promise.resolve({
      screen: screen(url.endsWith('/mock') ? mock : build),
      png: Buffer.from(url),
    })) as unknown as typeof capture;
const realPng = (w: number, h: number) => {
  const W = w * 4;
  const data = new Uint8Array(W * h * 4 * 4).fill(255);
  for (let y = h; y < h * 2; y++) for (let x = W / 4; x < W / 2; x++) data.set([0, 0, 0, 255], (y * W + x) * 4);
  return quickPng({ width: W, height: h * 4, data });
};
const dir = () => mkdtempSync(path.join(tmpdir(), 'gate-'));

async function run(out: string, build: Item[], mock: Item[], name = 's') {
  await lintState({ name, out, url: 'build', mock: 'mock', main: 'main', drift: true }, grab(build, mock));
  return stamp(out, [name]);
}

describe('a mock of one component, smaller than the build', () => {
  const small = ((url: string) =>
    Promise.resolve({
      // small, as the build's picture is cut to the size both screens share
      screen: url.endsWith('/mock')
        ? { width: 100, height: 50, items: [item()] }
        : { width: 134, height: 300, items: [item()] },
      // the rule reads screen sizes, not picture sizes. Tiny pictures spare the CPU: full-size took
      // 15 times longer on a busy runner
      png: realPng(url.endsWith('/mock') ? 30 : 40, url.endsWith('/mock') ? 15 : 90),
    })) as unknown as typeof capture;
  const base = () => ({ name: 's', out: dir(), url: 'build', mock: 'mock', main: 'main', drift: true });
  it('fails with no scope', async () => {
    await expect(lintState(base(), small)).rejects.toThrow('the mock is smaller than the build');
  });
  it('runs with one', async () => {
    await expect(lintState({ ...base(), scope: '#panel' }, small)).resolves.toBeTruthy();
  });
});

describe('problems', () => {
  it('passes a clean, current state and says when a picture changed after the run', async () => {
    const out = dir();
    const g = await run(out, [item()], [item()]);
    expect(problems(out, g, 'screens')).toEqual([]);
    writeFileSync(path.join(out, 's-lint-build.png'), 'other');
    expect(problems(out, g, 'screens')[0]).toContain('changed since it was last run');
  });

  it('names an item missing from the build as unresolved drift', async () => {
    const out = dir();
    const g = await run(
      out,
      [item()],
      [item(), item({ id: 'b', key: 'b', label: 'b', box: { x: 0, y: 60, w: 100, h: 50 } })],
    );
    expect(problems(out, g, 'screens').join()).toContain('drift');
    expect(problems(out, g, 'build')).toEqual([]);
  });

  it('wants main captured whenever a mock was, so the mock is held to main outside the feature', async () => {
    const out = dir();
    await lintState({ name: 's', out, url: 'build', mock: 'mock', drift: true }, grab([item()], [item()]));
    const g = stamp(out);
    expect(problems(out, g, 'mock').join()).toContain('main was not captured');
    expect(problems(out, g, 'build')).toEqual([]);
  });

  it('wants a mock measured or a reason it was not checked', async () => {
    const out = dir();
    await lintState({ name: 's', out, url: 'build' }, grab([item()], []));
    const g = stamp(out);
    expect(problems(out, g, 'mock')[0]).toContain('none is marked not checked');
    g.notChecked.s = 'no source saved';
    expect(problems(out, g, 'mock')).toEqual([]);
  });

  it('says to run the lint when there are no results', () => {
    const out = dir();
    expect(problems(out, gateOf(out), 'build')[0]).toContain('run the lint first');
  });
});

describe('rounds', () => {
  const comment = { state: 's', text: 'off centre', outcome: 'rule-bug' as const, note: 'centred' };

  it('refuses a missing gate, a short list, an unknown state and an unclassified comment', async () => {
    const out = dir();
    expect(() => startRound(out, [], 0)).toThrow('no gate.json');
    await run(out, [item()], [item()]);
    expect(() => startRound(out, [], 2)).toThrow('classify every one');
    expect(() => startRound(out, [{ ...comment, state: 'zz' }], 1)).toThrow('not a state');
    expect(() => startRound(out, [{ ...comment, outcome: 'x' as 'rule-bug' }], 1)).toThrow('outcome');
    expect(() => startRound(out, [{ ...comment, note: '' }], 1)).toThrow('which rule');
    expect(() => startRound(out, [{ ...comment, outcome: 'new-rule' }], 1)).toThrow('would measure');
  });

  it('opens the next round and counts a state by the rounds that commented on it', async () => {
    const out = dir();
    await run(out, [item()], [item()]);
    const g = startRound(out, [comment], 1);
    expect(g.round).toBe(2);
    expect(stateRound(g, 's')).toBe(2);
    expect(stateRound(g, 'other')).toBe(1);
    expect(readGate(out)?.rounds[0].comments).toHaveLength(1);
  });
});

describe('readGate', () => {
  it('reads nothing from a file that is not a gate', () => {
    const out = dir();
    expect(readGate(out)).toBeNull();
    writeFileSync(path.join(out, 'gate.json'), '{"page":3}');
    expect(readGate(out)).toBeNull();
    writeGate(out, gateOf(out));
    expect((JSON.parse(readFileSync(path.join(out, 'gate.json'), 'utf8')) as Json).round).toBe(1);
  });
});
