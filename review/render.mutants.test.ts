import { afterEach, describe, expect, it, vi } from 'vitest';
import { runAsScript, stepOutputs } from '../lib/test-script.ts';
import { carriedSection, renderPrompt } from './render.ts';
import { testFolder } from './testApp.ts';

afterEach(() => vi.restoreAllMocks());

describe('carriedSection, on its edges', () => {
  it('gives only the first seven characters of the commit', () => {
    const lines = carriedSection([{ file: 'a.ts', sha: 'abcdef0123456789'.repeat(2) }], {
      base: 'main',
    }).split('\n');
    expect(lines.at(-1)).toBe('   - `a.ts`, reviewed at abcdef0');
  });
});

describe('renderPrompt, on its edges', () => {
  it('lists no unread file as an empty list', () => {
    const settings = { instructions: null, guide: '', skip: [], advisor: null, skipBots: [] };
    const prompt = renderPrompt('followup', settings, {
      repo: 'o/r',
      pr: '1',
      base: 'main',
      repoDir: '/r',
    });
    expect(prompt.split('\n')).toContain('[]');
  });
});

describe('the command line', () => {
  it('writes the prompt and the skip globs, and the turn cap for the follow-up only', async () => {
    const root = testFolder({
      '.github/ci.json': '{"review": {"skip": ["gen/**"]}}',
    });
    const file = new URL('./render.ts', import.meta.url).pathname;
    const run = async (pass: string, more: Record<string, string> = {}) => {
      const out = stepOutputs();
      const code = await runAsScript(file, [pass], {
        APP_ROOT: root,
        GITHUB_OUTPUT: out.file,
        REPO: 'o/r',
        PR: '4',
        ...more,
      });
      return { code, outputs: out.read() };
    };
    const review = await run('review');
    expect(review.code).toBe(0);
    expect(review.outputs.prompt).toContain('PR: 4');
    expect(review.outputs.skip).toBe('gen/**');
    expect(Object.keys(review.outputs)).not.toContain('max_turns');
    const followup = await run('followup', { UNREAD: 'a.ts\nb.ts' });
    expect(followup.outputs.prompt).toContain('["a.ts","b.ts"]');
    expect(followup.outputs.max_turns).toBe('40');
  });
});
