import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { findingsFor, readResult } from './result.ts';
import { MEASURE } from './measure.ts';
import { pageFunction } from '../../lib/test-page-function.ts';

const screen = { width: 402, height: 100, items: [] };
const good = { name: 'normal', checked: 4, build: screen, buildFile: 'normal-lint-build.png' };
const read = (v: unknown) => {
  const file = path.join(mkdtempSync(path.join(tmpdir(), 'result-')), 'r.json');
  writeFileSync(file, JSON.stringify(v));
  return readResult(file);
};

describe('readResult', () => {
  it('reads a result and derives its findings from the screens', () => {
    const r = read({ ...good, findings: [{ severity: 'deliberate' }] });
    expect(r.findings).toEqual([]);
    expect(findingsFor(r)).toEqual([]);
  });

  it.each([
    ['a name with a path in it', { ...good, name: '../x' }],
    ['no build', { ...good, build: undefined }],
    ['a screen with no size', { ...good, build: { items: [] } }],
    ['a picture named with a path', { ...good, buildFile: '../x.png' }],
    ['a hidden picture', { ...good, buildFile: '.x.png' }],
    ['sizes that are not numbers', { ...good, scale: ['a'] }],
    ['a mock that is not a screen', { ...good, mock: 3 }],
  ])('refuses %s', (_what, v) => {
    expect(() => read(v)).toThrow('is not a layout lint result');
  });

  const item = (over: Record<string, unknown> = {}) => ({
    id: 'a',
    label: 'a',
    kind: 'control',
    box: { x: 0, y: 0, w: 10, h: 10 },
    ...over,
  });
  const withItems = (items: unknown[]) => ({ ...good, build: { ...screen, items } });

  it('holds the items kept from before a cut to the same shape', () => {
    const view = (items: unknown[]) => ({ ...good, build: { ...screen, view: { whole: { items } } } });
    expect(() => read(view([item()]))).not.toThrow();
    expect(() => read(view([item({ ok: [{ rule: 'dead-band', reason: '' }] })]))).toThrow(
      'is not a layout lint result',
    );
  });

  it('reads items of a good shape, an exception with a reason included', () => {
    const ok = [{ rule: 'tap-area', reason: 'a link in a sentence' }];
    expect(read(withItems([item({ ok, tap: { x: 0, y: 0, w: 5, h: 5 } })])).build.items).toHaveLength(1);
  });

  it('reads an item with no ink, which the measuring writes as null', () => {
    expect(read(withItems([item({ ink: null })])).build.items).toHaveLength(1);
  });

  it('refuses ink that is not a box', () => {
    expect(() => read(withItems([item({ ink: { x: 0 } })]))).toThrow('is not a layout lint result');
  });

  it.each([
    ['an item that is null', null],
    ['an unknown kind', item({ kind: 'nope' })],
    ['a box with a string in it', item({ box: { x: '0', y: 0, w: 10, h: 10 } })],
    ['a tap area of strings', item({ tap: { x: 0, y: 0, w: '44', h: '44' } })],
    ['an exception with no reason', item({ ok: [{ rule: 'tap-area' }] })],
    ['an exception whose reason is a dash', item({ ok: [{ rule: 'tap-area', reason: '-' }] })],
    ['an exception list that is not a list', item({ ok: 'yes' })],
    ['an item with no id', item({ id: undefined })],
  ])('refuses %s', (_what, bad) => {
    expect(() => read(withItems([bad]))).toThrow('is not a layout lint result');
  });

  it('refuses null', () => {
    expect(() => read(null)).toThrow('is not a layout lint result');
  });
});

describe('MEASURE', () => {
  it('is an expression a browser can run: it parses', () => {
    expect(() => pageFunction(`return ${MEASURE}`)).not.toThrow();
  });
});
