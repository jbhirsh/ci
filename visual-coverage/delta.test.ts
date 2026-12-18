import { describe, expect, it } from 'vitest';
import type { Facts } from './compare.ts';
import { delta } from './delta.ts';

const facts = (over: {
  keys?: string[];
  handwritten?: string[];
  generated?: string[];
  exceptions?: Record<string, string>;
}): Facts => ({
  offered: (over.keys ?? []).map((key) => ({ key, via: 'a link' })),
  sidecar: {
    shots: [
      ...(over.handwritten ?? []).map((name) => ({
        name,
        path: '/',
        open: [],
        png: `${name}.png`,
        generated: false,
        why: 'filled',
      })),
      ...(over.generated ?? []).map((name) => ({
        name,
        path: '/',
        open: [],
        png: `${name}.png`,
        generated: true,
      })),
    ],
  },
  pngs: new Set(),
  exceptions: over.exceptions ? { exceptions: over.exceptions } : undefined,
  attempts: new Map(),
});

describe('delta', () => {
  it('lists what the head has that the base has not', () => {
    const base = facts({ keys: ['/', '/a'], handwritten: ['x'], exceptions: { '/a': 'why' } });
    const head = facts({
      keys: ['/', '/a', '/b', '/ › dialog:New'],
      handwritten: ['x', 'y'],
      generated: ['g'],
      exceptions: { '/a': 'why', '/b': 'because' },
    });
    expect(delta(head, base)).toEqual({
      newKeys: ['/b', '/ › dialog:New'],
      handwritten: ['y'],
      exceptions: ['/b'],
    });
  });

  it('adds nothing when the head has nothing new, or has less', () => {
    const base = facts({ keys: ['/', '/a'], handwritten: ['x'] });
    expect(delta(facts({ keys: ['/'] }), base)).toEqual({
      newKeys: [],
      handwritten: [],
      exceptions: [],
    });
  });

  it('counts a generated shot as no handwritten scenario', () => {
    const base = facts({ keys: ['/'], handwritten: ['x'] });
    expect(delta(facts({ keys: ['/'], generated: ['new'], handwritten: ['x'] }), base)).toEqual({
      newKeys: [],
      handwritten: [],
      exceptions: [],
    });
  });

  it('holds a head to nothing against a base with no coverage data', () => {
    const head = facts({ keys: ['/', '/a'], handwritten: ['x'], exceptions: { '/a': 'why' } });
    const empty = { newKeys: [], handwritten: [], exceptions: [] };
    expect(delta(head, null)).toEqual(empty);
    expect(delta(head, facts({}))).toEqual(empty);
  });

  it('knows a base that has only shots, or only keys, holds data', () => {
    const head = facts({ keys: ['/a'], handwritten: ['y'] });
    expect(delta(head, facts({ keys: ['/'] })).newKeys).toEqual(['/a']);
    expect(delta(head, facts({ handwritten: ['x'] })).handwritten).toEqual(['y']);
  });

  it('reads a badly shaped exceptions file as none', () => {
    const base = { ...facts({ keys: ['/'] }), exceptions: { bad: true } };
    const head = { ...facts({ keys: ['/'] }), exceptions: { bad: true } };
    expect(delta(head, base).exceptions).toEqual([]);
  });
});
