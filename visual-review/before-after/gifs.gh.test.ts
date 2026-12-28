import { describe, expect, it, vi } from 'vitest';
import { program } from '../../lib/test-programs.ts';
import { renderedBody } from './gifs.ts';

vi.mock('node:child_process', async () => (await import('../../lib/test-programs.ts')).childProcess);

describe('renderedBody', () => {
  it('asks gh for the rendered description, and reads none as empty', () => {
    program('gh', (args) => JSON.stringify(args[3] === 'none' ? {} : { body_html: args.join(' ') }));
    expect(renderedBody('repos/o/r/pulls/7')).toBe('api -H Accept: application/vnd.github.full+json repos/o/r/pulls/7');
    expect(renderedBody('none')).toBe('');
  });

  it('reads a rendered description of many megabytes', () => {
    program('gh', () => JSON.stringify({ body_html: 'a'.repeat(2_000_000) }));
    expect(renderedBody('repos/o/r/pulls/7')).toHaveLength(2_000_000);
  });
});
