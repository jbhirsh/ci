import { describe, expect, it, vi } from 'vitest';
import { committed } from '../lib/test-programs.ts';
import { loadConfig } from './config.ts';
import { writeFiles } from './testApp.ts';

vi.mock('node:child_process', async () => (await import('../lib/test-programs.ts')).childProcess);

describe('loadConfig', () => {
  it("reads the tool's key from the ref, not from the PR's edit", () => {
    const root = committed({ '.github/ci.json': '{"review": {"skip": ["a/**"]}}' });
    writeFiles(root, { '.github/ci.json': '{"review": {"skip": ["evil/**"]}}' });
    expect(loadConfig('review', { root, ref: 'origin/main' })).toEqual({ skip: ['a/**'] });
    expect(loadConfig('review', { root })).toEqual({ skip: ['evil/**'] });
  });
  it('is empty when the ref has no ci.json or no key', () => {
    expect(loadConfig('review', { root: committed({}), ref: 'origin/main' })).toEqual({});
    const root = committed({ '.github/ci.json': '{"mutation": {}}' });
    expect(loadConfig('review', { root, ref: 'origin/main' })).toEqual({});
  });
});
