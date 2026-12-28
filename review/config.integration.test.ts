import { describe, expect, it } from 'vitest';
import { readAppFile } from './config.ts';
import { testApp, writeFiles } from './testApp.ts';

describe('readAppFile', () => {
  it('reads the working tree without a ref, and the ref with one', () => {
    const root = testApp({ 'a.md': 'committed' });
    writeFiles(root, { 'a.md': 'edited' });
    expect(readAppFile('a.md', { root })).toBe('edited');
    expect(readAppFile('a.md', { root, ref: 'origin/main' })).toBe('committed');
  });
  it('is null for a file that is not there', () => {
    const root = testApp({});
    expect(readAppFile('nope.md', { root })).toBeNull();
    expect(readAppFile('nope.md', { root, ref: 'origin/main' })).toBeNull();
    expect(readAppFile('package.json', { root, ref: 'origin/gone' })).toBeNull();
  });
});
