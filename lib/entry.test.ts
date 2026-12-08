import { mkdtempSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { describe, expect, it } from 'vitest';
import { isMain } from './entry.ts';

function files() {
  const dir = mkdtempSync(path.join(tmpdir(), 'entry-'));
  const real = path.join(dir, 'real.ts');
  writeFileSync(real, '');
  const link = path.join(dir, 'link.ts');
  symlinkSync(real, link);
  return { real, link, url: pathToFileURL(real).href };
}

describe('isMain', () => {
  it('is true for the file started directly, and for a symlink to it', () => {
    const { real, link, url } = files();
    expect(isMain(url, real)).toBe(true);
    expect(isMain(url, link)).toBe(true);
  });
  it('is false for another file, and when nothing was started', () => {
    const { real, url } = files();
    expect(isMain(url, real.replace('real', 'other'))).toBe(false);
    expect(isMain(url, undefined)).toBe(false);
    expect(isMain(url, '')).toBe(false);
  });
  it('compares a path that does not exist as it is given', () => {
    const missing = path.join(tmpdir(), 'entry-nothing-here.ts');
    expect(isMain(pathToFileURL(missing).href, missing)).toBe(true);
  });
  it('defaults to the script node was started on, which a test run is not', () => {
    expect(isMain(import.meta.url)).toBe(false);
  });
});
