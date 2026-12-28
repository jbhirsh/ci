import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { testApp } from '../../review/testApp.ts';
import { main } from './collect.ts';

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
