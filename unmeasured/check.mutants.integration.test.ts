import { describe, expect, it } from 'vitest';
import { testApp, writeFiles } from '../review/testApp.ts';
import { REPORT, readReport, trackedFiles } from './check.ts';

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
