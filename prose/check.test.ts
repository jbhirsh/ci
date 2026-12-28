import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { importOnly, runAsScript } from '../lib/test-script.ts';
import { appFindings, proseProblems } from './check.ts';

const LONG = `${Array.from({ length: 21 }, () => 'word').join(' ')}.`;

describe('the repo check', () => {
  it('asks for no TypeScript when the app has no source', () => {
    expect(appFindings('/nowhere', [])).toEqual([]);
  });
});

describe('proseProblems', () => {
  it('lists what a text adds to the one it replaces', () => {
    expect(proseProblems(LONG)).toEqual([expect.stringMatching(/^Writing: "word .*21 words/)]);
    expect(proseProblems(LONG, LONG)).toEqual([]);
  });
});

describe('node prose/check.ts', () => {
  const file = path.resolve(import.meta.dirname, 'check.ts');

  it('runs on the files named after the script, and not when imported', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    expect(await importOnly(file)).toBeUndefined();
    expect(log).not.toHaveBeenCalled();
    expect(await runAsScript(file, ['prose/action.yml'], {})).toBeTypeOf('number');
    expect(log.mock.calls.length).toBeGreaterThan(0);
    log.mockRestore();
  });
});

describe('which files the check reads', () => {
  it('asks no app for TypeScript with no app text', () => {
    expect(appFindings('/nonexistent', [])).toEqual([]);
  });
});
