import { describe, expect, it } from 'vitest';
import { testApp, writeFiles } from '../review/testApp.ts';
import { REPORT, classify, isSource, readEntries, readReport, trackedFiles } from './check.ts';

describe('isSource, on its edges', () => {
  it('skips a file in a test folder at any depth, never one only named like it', () => {
    expect(isSource('src/__tests__/a.ts')).toBe(false);
    expect(isSource('__mocks__/a.ts')).toBe(false);
    expect(isSource('a/b/__mocks__/c/d.ts')).toBe(false);
    expect(isSource('src/__tests__x/a.ts')).toBe(true);
  });
});

describe('readEntries, on its edges', () => {
  it('refuses a glob that is empty and a reason that is short, saying which', () => {
    expect(readEntries({ files: [': a good enough reason'] })).toEqual({
      entries: [],
      malformed: [
        '": a good enough reason" has no "<glob>: <reason>" shape: write the glob, ": ", then why it isn\'t measured.',
      ],
    });
    // The reason is what follows the colon, not the whole entry.
    expect(readEntries({ files: ['generated/long-folder-name.ts: ok'] })).toEqual({
      entries: [],
      malformed: [
        '"generated/long-folder-name.ts: ok" gives too short a reason: say in a few words why it isn\'t measured.',
      ],
    });
    expect(readEntries({ files: ['a.ts: three whole words'] }).entries).toEqual([
      { glob: 'a.ts', text: 'a.ts: three whole words' },
    ]);
  });
});

describe('classify, on its edges', () => {
  it('starts every list empty', () => {
    expect(classify([], new Set(), [])).toEqual({
      measured: [],
      listed: [],
      unmeasured: [],
      stale: [],
    });
  });
});

describe('readReport and trackedFiles, on their edges', () => {
  it('refuses a report that is no object, and keeps the cause of a failure', () => {
    const root = testApp({});
    for (const text of ['null', '5', '"x"', 'true']) {
      writeFiles(root, { [REPORT]: text });
      expect(() => readReport(root), text).toThrow("isn't a coverage report");
    }
    writeFiles(root, { [REPORT]: '{"a": ' });
    let thrown: unknown;
    try {
      readReport(root);
    } catch (error) {
      thrown = error;
    }
    expect((thrown as Error).cause).toBeInstanceOf(SyntaxError);
    try {
      trackedFiles('/no/such/folder');
    } catch (error) {
      thrown = error;
    }
    expect((thrown as Error).cause).toBeInstanceOf(Error);
  });
});
