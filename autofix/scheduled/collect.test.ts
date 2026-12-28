import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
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
