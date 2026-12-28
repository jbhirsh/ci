import { afterEach, describe, expect, it, vi } from 'vitest';
import { body, main, parseCommit, prCommits } from './check.ts';

afterEach(() => vi.restoreAllMocks());

describe('body, on its edges', () => {
  it('leaves out trailing blank lines and a final newline when dropping the trailers', () => {
    expect(body('s\n\nwhy\n\nCo-Authored-By: a <x>\n\n')).toBe('why');
    expect(body('s\n\nwhy\n\nCo-Authored-By: a <x>\n')).toBe('why');
    expect(body('s\n\nwhy\n\n\n\n')).toBe('why');
  });
  it('counts a block with one known trailer among others as trailers', () => {
    expect(body('s\n\nCo-Authored-By: a <x>\nFixes: b')).toBe('');
    expect(body('s\n\nFixes: b\nCo-Authored-By: a <x>')).toBe('');
  });
});

describe('parseCommit, on its edges', () => {
  it('refuses a field of the wrong type, or a missing one', () => {
    const ok = { sha: 'abc1234', login: 'u', parents: 1, message: 'm' };
    for (const [field, value] of [
      ['sha', 1],
      ['login', 1],
      ['login', undefined],
      ['parents', '1'],
      ['parents', undefined],
      ['message', 1],
      ['message', undefined],
    ] as const) {
      expect(() => parseCommit(JSON.stringify({ ...ok, [field]: value })), field).toThrow(
        'unexpected commit from the API',
      );
    }
    expect(() => parseCommit('null')).toThrow('unexpected commit from the API');
  });
});

describe('prCommits and main, on their edges', () => {
  const line = JSON.stringify({ sha: 'abc1234', login: 'u', parents: 1, message: 's\n\nwhy' });
  it('skips a line of only spaces', () => {
    expect(prCommits('o/r', '1', () => `${line}\n   \n${line}\n \t \n`)).toHaveLength(2);
  });
  it('needs the repository and the PR, each', () => {
    const run = () => `${line}\n`;
    expect(() => main({ GITHUB_REPOSITORY: 'o/r' }, run, () => {})).toThrow('are needed');
    expect(() => main({ PR_NUMBER: '1' }, run, () => {})).toThrow('are needed');
    expect(() => main({ GITHUB_REPOSITORY: '', PR_NUMBER: '1' }, run, () => {})).toThrow('are needed');
    expect(main({ GITHUB_REPOSITORY: 'o/r', PR_NUMBER: '1' }, run, () => {})).toBe(0);
  });
});
