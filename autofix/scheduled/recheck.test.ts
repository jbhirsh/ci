import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { MAX_CHARS, MAX_LINES, main, parseRecheck, sha256, tail } from './recheck.ts';
import type { Json } from '../../lib/test-json.ts';

const PATCH = 'diff --git a/src/a.ts b/src/a.ts\n--- a/src/a.ts\n+++ b/src/a.ts\n@@ -1 +1 @@\n-a\n+b\n';
const SHA = sha256(PATCH);
const tmp = () => mkdtempSync(path.join(tmpdir(), 'recheck-'));

describe('tail', () => {
  it('keeps the last lines, and at most MAX_CHARS', () => {
    const many = Array.from({ length: MAX_LINES + 5 }, (_, i) => `line ${i}`).join('\n');
    expect(tail(many).split('\n')).toHaveLength(MAX_LINES);
    expect(tail(many).endsWith(`line ${MAX_LINES + 4}`)).toBe(true);
    expect(tail('x'.repeat(MAX_CHARS + 10))).toHaveLength(MAX_CHARS);
  });
});

describe('parseRecheck', () => {
  it('reads a result, and refuses anything else', () => {
    expect(parseRecheck(`{"status":"passed","exit":0,"sha":"${SHA}","output":"ok"}`)).toEqual({
      status: 'passed',
      exit: 0,
      sha: SHA,
      output: 'ok',
    });
    expect(parseRecheck('{"status":"refused","exit":1.5,"sha":"zz","output":"x"}')).toEqual({
      status: 'refused',
      output: 'x',
    });
    for (const bad of [null, 'nope', '1', 'null', '{"status":"great","output":""}', '{"status":"passed"}']) {
      expect(parseRecheck(bad)).toBeNull();
    }
  });
});

describe('main', () => {
  it('says when there is no patch, and never runs the check', () => {
    const out = main('apply', { DIR: tmp() }, { root: '/x', git: () => '' });
    expect(out.applied).toBe('false');
    expect((JSON.parse(out.result) as Json).status).toBe('no-patch');
  });
  it('applies an allowed patch, naming its SHA, and refuses one outside the rules', () => {
    const dir = tmp();
    writeFileSync(path.join(dir, 'fix.patch'), PATCH);
    const git = (...args: string[]) => (args[0] === 'diff' ? ':100644 100644 a b M\0src/a.ts\0' : '');
    expect(main('apply', { DIR: dir, ALLOWED: 'src/**' }, { root: '/x', git })).toEqual({
      applied: 'true',
      sha: SHA,
    });
    const out = main('apply', { DIR: dir, ALLOWED: 'src/**', REFUSED: 'src/a.ts' }, { root: '/x', git });
    expect(out.applied).toBe('false');
    expect(JSON.parse(out.result) as Json).toMatchObject({ status: 'refused', sha: SHA });
    expect((JSON.parse(out.result) as Json).output).toContain('- `src/a.ts`');
  });
  it("reads the result recheck/action.yml's expression builds", () => {
    const action = readFileSync(path.join(import.meta.dirname, 'recheck/action.yml'), 'utf8');
    expect(action).toContain(`format('{{"status":"{0}","sha":"{1}","remaining":{3},"output":{2}}}'`);
    // What that format makes of a failed run whose log holds quotes.
    const built = `{"status":"failed","sha":"${SHA}","remaining":null,"output":${JSON.stringify('a "b"\nc')}}`;
    expect(parseRecheck(built)).toEqual({ status: 'failed', sha: SHA, output: 'a "b"\nc' });
    const cleared = `{"status":"passed","remaining":0,"output":""}`;
    expect(parseRecheck(cleared)).toEqual({ status: 'passed', remaining: 0, output: '' });
  });
  it('takes a sha only when the whole text is 64 hex digits', () => {
    const result = (sha: string) => parseRecheck(JSON.stringify({ status: 'passed', sha, output: '' }));
    expect(result('a'.repeat(64))).toMatchObject({ sha: 'a'.repeat(64) });
    expect(result(`x${'a'.repeat(64)}`)).not.toHaveProperty('sha');
    expect(result(`${'a'.repeat(64)}x`)).not.toHaveProperty('sha');
  });
  it('takes a remaining count only as a whole number from 0 up', () => {
    const result = (remaining: unknown) => parseRecheck(JSON.stringify({ status: 'passed', remaining, output: '' }));
    expect(result(3)).toMatchObject({ remaining: 3 });
    for (const bad of [-1, 1.5, '0', null]) expect(result(bad)).not.toHaveProperty('remaining');
  });
  it('needs DIR and a known command', () => {
    expect(() => main('apply', {})).toThrow('DIR is not set');
    expect(() => main('record', {})).toThrow('usage');
    expect(() => main('nope', {})).toThrow('usage');
  });
});
