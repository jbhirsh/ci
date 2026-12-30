import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { narrow, narrowFile, staysPut } from './narrow.ts';
import type { Json } from '../lib/test-json.ts';

const at = (id: string, line: number, extra: Record<string, unknown> = {}) => ({
  id,
  location: { start: { line, column: 1 }, end: { line, column: 5 } },
  ...extra,
});

describe('staysPut, on its edges', () => {
  it('checks the start up to the end line, not the whole earlier file', () => {
    // Line 1 reads the same, and is repeated further down; the earlier file's
    // whole text is not.
    expect(staysPut('x\nq', 'x\nx\nz')(1)).toBe(false);
    expect(staysPut('x\nq', 'x\ny\nz')(1)).toBe(true);
  });
  it('stays through the whole of a file that is the same, or longer, or shorter', () => {
    expect(staysPut('a\nb', 'a\nb')(2)).toBe(true);
    expect(staysPut('a\nb', 'a\nb')(3)).toBe(false);
    expect(staysPut('a\nb\nc', 'a\nb')(3)).toBe(false);
  });
});

describe('narrow, on its edges', () => {
  const lines = 'a\nb\nc\nd';
  it('keeps a mutant that is not static whatever covers it, when static ones are ignored', () => {
    const report = {
      files: {
        'src/a.ts': {
          source: lines,
          mutants: [
            at('1', 2, { status: 'NoCoverage' }),
            at('2', 3, { status: 'Survived', static: true }),
            at('3', 4, { status: 'Killed', static: false, coveredBy: [] }),
          ],
        },
      },
    };
    const ids = (out: ReturnType<typeof narrow>) => out.files?.['src/a.ts'].mutants?.map((m) => m.id);
    expect(ids(narrow(report, ['src/a.ts'], '/repo', { read: () => lines, ignoresStatic: true }))).toEqual(['1', '3']);
    expect(ids(narrow(report, ['src/a.ts'], '/repo', { read: () => lines }))).toEqual(['1', '2', '3']);
  });
  it('reads no file for one the report holds no source of', () => {
    const report = { files: { 'src/a.ts': { mutants: [at('1', 1)] } } };
    const read = (): string | null => 'a';
    expect(narrow(report, ['src/a.ts:1-1'], '/repo', { read }).files?.['src/a.ts'].mutants).toEqual([]);
  });
});

describe('narrowFile, on its edges', () => {
  it('keeps static results no test covers unless told the run ignores them', () => {
    const cwd = mkdtempSync(path.join(tmpdir(), 'narrow-file-'));
    mkdirSync(path.join(cwd, 'src'));
    const file = path.join(cwd, 'incremental.json');
    writeFileSync(
      file,
      JSON.stringify({
        files: { 'src/a.ts': { mutants: [at('1', 1, { static: true, coveredBy: [] })] } },
      }),
    );
    narrowFile(file, ['src/a.ts'], cwd, { log: () => {} });
    expect((JSON.parse(readFileSync(file, 'utf8')) as Json).files['src/a.ts'].mutants).toHaveLength(1);
    narrowFile(file, ['src/a.ts'], cwd, { log: () => {}, ignoresStatic: true });
    expect((JSON.parse(readFileSync(file, 'utf8')) as Json).files['src/a.ts'].mutants).toHaveLength(0);
  });
});

describe('narrow, on a report that names no source', () => {
  it('empties a file with ranges when the report holds no source, however the file reads now', () => {
    const report = {
      files: { 'src/a.ts': { mutants: [at('1', 2, { status: 'Survived' })] } },
    };
    const out = narrow(report, ['src/a.ts:1-3'], '/x', { read: () => 'a\nb\nc' });
    expect(out.files?.['src/a.ts'].mutants).toEqual([]);
  });
});
