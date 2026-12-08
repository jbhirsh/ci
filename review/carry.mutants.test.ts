import { describe, expect, it } from 'vitest';
import { parseRecord, readPlan } from './carry.ts';

const sha = 'a'.repeat(40);

describe('parseRecord, on its edges', () => {
  it('takes a context only as a text of 64 hex digits', () => {
    const record = (context: unknown) =>
      JSON.stringify({ version: 1, context, files: { 'a.ts': { patchId: sha, sha } } });
    expect(parseRecord(record('c'.repeat(64)))?.context).toBe('c'.repeat(64));
    expect(parseRecord(record(Array<string>(64).fill('c')))).toBeNull();
    expect(parseRecord(record(5))).toBeNull();
    expect(parseRecord(null)).toBeNull();
    expect(parseRecord('')).toBeNull();
  });
});

describe('readPlan, on its edges', () => {
  it('is null for no file', () => {
    expect(readPlan(undefined)).toBeNull();
    expect(readPlan('')).toBeNull();
  });
});
