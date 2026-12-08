import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { readResult } from './result.ts';

const screen = { width: 402, height: 100, items: [] };
const good = { name: 'normal', checked: 4, build: screen, buildFile: 'normal-lint-build.png' };
const read = (v: unknown) => {
  const file = path.join(mkdtempSync(path.join(tmpdir(), 'result-m-')), 'r.json');
  writeFileSync(file, JSON.stringify(v));
  return readResult(file);
};
const why = (v: unknown) => {
  try {
    read(v);
  } catch (e) {
    return /\((\w+)\): run the lint/.exec((e as Error).message)?.[1] ?? (e as Error).message;
  }
  return 'ok';
};
const item = (over: Record<string, unknown> = {}) => ({
  id: 'a',
  label: 'a',
  kind: 'control',
  box: { x: 0, y: 0, w: 10, h: 10 },
  ...over,
});
const withItems = (items: unknown[]) => ({ ...good, build: { ...screen, items } });

describe('readResult says what is wrong', () => {
  it('names the name', () => {
    expect(why(null)).toBe('name');
    expect(why({ ...good, name: 5 })).toBe('name');
    expect(why({ ...good, name: undefined })).toBe('name');
    expect(why({ ...good, name: 'x/y' })).toBe('name');
    expect(why({ ...good, name: 'x y' })).toBe('name');
    expect(why({ ...good, name: '../x' })).toBe('name');
    expect(why({ ...good, name: 'a-b_c1' })).toBe('ok');
  });
  it('names a screen that is not one, on any of the three', () => {
    expect(why({ ...good, build: { ...screen, width: '402' } })).toBe('screen');
    expect(why({ ...good, build: { ...screen, height: null } })).toBe('screen');
    expect(why({ ...good, build: { ...screen, items: 'x' } })).toBe('screen');
    expect(why({ ...good, mock: 3 })).toBe('screen');
    expect(why({ ...good, main: 3 })).toBe('screen');
    expect(why({ ...good, main: { ...screen, width: Infinity } })).toBe('screen');
    expect(why({ ...good, mock: screen, main: screen })).toBe('ok');
  });
  it('names a picture that is not a plain file name', () => {
    expect(why({ ...good, buildFile: 5 })).toBe('picture');
    expect(why({ ...good, buildFile: 'a/b.png' })).toBe('picture');
    expect(why({ ...good, buildFile: 'x.png/y' })).toBe('picture');
    expect(why({ ...good, buildFile: '.x.png' })).toBe('picture');
    expect(why({ ...good, buildFile: '' })).toBe('picture');
    expect(why({ ...good, mockFile: 5 })).toBe('picture');
    expect(why({ ...good, mockFile: '../m.png' })).toBe('picture');
    expect(why({ ...good, mockFile: 'm.png' })).toBe('ok');
  });
  it('names drift and scale', () => {
    expect(why({ ...good, drift: 'yes' })).toBe('drift');
    expect(why({ ...good, drift: true })).toBe('ok');
    expect(why({ ...good, drift: false })).toBe('ok');
    expect(why({ ...good, scale: 'a' })).toBe('scale');
    expect(why({ ...good, scale: [1, 'a'] })).toBe('scale');
    expect(why({ ...good, scale: ['a', 1] })).toBe('scale');
    expect(why({ ...good, scale: [1, 2] })).toBe('ok');
  });
  it('counts the checks, or none', () => {
    expect(read({ ...good, checked: 7 }).checked).toBe(7);
    expect(read({ ...good, checked: '7' }).checked).toBe(0);
  });
});

describe('readResult refuses an item whose shape could hide a finding', () => {
  const ok = { rule: 'tap-area', reason: 'a link in a sentence' };
  it('wants strings for its id and label', () => {
    expect(why(withItems([item({ label: 5 })]))).toBe('screen');
    expect(why(withItems([item({ id: 5 })]))).toBe('screen');
    expect(why(withItems([null]))).toBe('screen');
  });
  it('wants a kind it knows, and boxes of numbers', () => {
    expect(why(withItems([item({ kind: 'weird' })]))).toBe('screen');
    expect(why(withItems([item({ box: { x: 0, y: 0, w: 'a', h: 1 } })]))).toBe('screen');
    expect(why(withItems([item({ ink: { x: 0 } })]))).toBe('screen');
    expect(why(withItems([item({ ink: null })]))).toBe('ok');
    expect(why(withItems([item({ tap: 'big' })]))).toBe('screen');
  });
  it('wants every exception to have a rule and a reason of real words', () => {
    expect(why(withItems([item({ ok: [ok] })]))).toBe('ok');
    expect(why(withItems([item({ ok: 'x' })]))).toBe('screen');
    expect(why(withItems([item({ ok: [ok, { rule: 'tap-area', reason: 'ab' }] })]))).toBe('screen');
    expect(why(withItems([item({ ok: [{ rule: 'tap-area', reason: 'abc' }] })]))).toBe('ok');
    expect(why(withItems([item({ ok: [{ rule: 'tap-area' }] })]))).toBe('screen');
    expect(why(withItems([item({ ok: [{ reason: 'a link in a sentence' }] })]))).toBe('screen');
    expect(why(withItems([item({ ok: [ok, { rule: 5, reason: 'a link in a sentence' }] })]))).toBe(
      'screen',
    );
    expect(why(withItems([item({ ok: [ok, null] })]))).toBe('screen');
    expect(why(withItems([item({ ok: [null, ok] })]))).toBe('screen');
  });
});
