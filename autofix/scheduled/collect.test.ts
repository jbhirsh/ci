import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { testApp } from '../../review/testApp.ts';
import { MAX_LOG, main, passLog } from './collect.ts';

describe('crashed', () => {
  it('retries a pass that never took a turn, not one that did', () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'collect-'));
    const ran = path.join(dir, 'ran.json');
    writeFileSync(ran, JSON.stringify([{ type: 'assistant' }]));
    expect(main('crashed', { EXECUTION_FILE: ran }, dir)).toEqual({ retry: 'false' });
    expect(main('crashed', { EXECUTION_FILE: path.join(dir, 'none.json') }, dir)).toEqual({
      retry: 'true',
    });
    expect(main('crashed', {}, dir)).toEqual({ retry: 'true' });
  });
});

describe('collect', () => {
  it('leaves the report and the tree as a patch, new files included', () => {
    const root = testApp({ 'a.ts': 'one\n' });
    writeFileSync(path.join(root, 'a.ts'), 'two\n');
    writeFileSync(path.join(root, 'b.ts'), 'new\n');
    const out = mkdtempSync(path.join(tmpdir(), 'out-'));
    const report = path.join(out, '..', `${path.basename(out)}.md`);
    writeFileSync(report, 'R');
    expect(main('collect', { OUT_DIR: out, REPORT_FILE: report }, root)).toEqual({
      changed: 'true',
    });
    expect(readFileSync(path.join(out, 'report.md'), 'utf8')).toBe('R');
    const patch = readFileSync(path.join(out, 'fix.patch'), 'utf8');
    expect(patch).toContain('diff --git a/a.ts b/a.ts');
    expect(patch).toContain('+two');
    expect(patch).toContain('diff --git a/b.ts b/b.ts');
  });
  it('writes no patch for a clean tree', () => {
    const root = testApp({ 'a.ts': 'one\n' });
    const out = mkdtempSync(path.join(tmpdir(), 'out-'));
    expect(main('collect', { OUT_DIR: out }, root)).toEqual({ changed: 'false' });
    expect(existsSync(path.join(out, 'fix.patch'))).toBe(false);
  });
  it('needs OUT_DIR and a known command', () => {
    expect(() => main('collect', {}, '/x')).toThrow('OUT_DIR is not set');
    expect(() => main('nope', {}, '/x')).toThrow('usage');
  });
});

describe('passLog', () => {
  it("keeps the end of the last pass's result", () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'log-'));
    const first = path.join(dir, 'a.json');
    const second = path.join(dir, 'b.json');
    writeFileSync(first, JSON.stringify([{ type: 'result', subtype: 'success', result: 'one' }]));
    writeFileSync(
      second,
      JSON.stringify([
        { type: 'assistant' },
        { type: 'result', subtype: 'error_max_turns', result: 'y'.repeat(MAX_LOG + 10) },
      ]),
    );
    const log = passLog([first, second]);
    expect(log.startsWith('error_max_turns, 2 messages')).toBe(true);
    expect(log.endsWith('y'.repeat(MAX_LOG))).toBe(true);
    expect(passLog([first, path.join(dir, 'none.json')])).toBe('success, 1 messages\n\none');
  });
  it('says when there is nothing to read', () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'log-'));
    const bad = path.join(dir, 'bad.json');
    writeFileSync(bad, 'not json');
    const obj = path.join(dir, 'obj.json');
    writeFileSync(obj, '{}');
    expect(passLog([bad, obj])).toBe('The pass left no execution file.');
    const empty = path.join(dir, 'empty.json');
    writeFileSync(empty, '[]');
    expect(passLog([empty])).toBe('no result, 0 messages');
  });
});

describe('collect drops a patch Claude left', () => {
  it('removes fix.patch before taking its own', () => {
    const root = testApp({ 'a.ts': 'one\n' });
    const out = mkdtempSync(path.join(tmpdir(), 'out-'));
    writeFileSync(path.join(out, 'fix.patch'), 'planted');
    main('collect', { OUT_DIR: out }, root);
    expect(existsSync(path.join(out, 'fix.patch'))).toBe(false);
    expect(readFileSync(path.join(out, 'log.md'), 'utf8')).toBe('The pass left no execution file.');
  });
});
