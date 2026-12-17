import { execFileSync } from 'node:child_process';
import { expect, it, vi } from 'vitest';
import { gh } from './cli.ts';

vi.mock('node:child_process', () => ({ execFileSync: vi.fn(() => 'out') }));

it('asks gh api, with room for a large PR', () => {
  expect(gh(['repos/o/r/pulls/1'])).toBe('out');
  expect(execFileSync).toHaveBeenCalledWith('gh', ['api', 'repos/o/r/pulls/1'], {
    encoding: 'utf8',
    maxBuffer: 256 * 1024 * 1024,
  });
});
