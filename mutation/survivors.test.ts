import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { MAX_CHARS } from '../lib/comment.ts';
import type { Api } from '../lib/comment.ts';
import { importOnly, runAsScript } from '../lib/test-script.ts';
import { RESULTS } from './caught.ts';
import { MARKER, body, main } from './survivors.ts';
import { SOURCE, mutant } from './test-caught.ts';
import { writeFiles } from './test-repo.ts';

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

/** An app whose results hold `mutants` of one file. */
function app(mutants: object[] | null) {
  const root = mkdtempSync(path.join(tmpdir(), 'survivors-'));
  if (mutants) {
    writeFiles(root, { [RESULTS]: JSON.stringify({ files: { 'src/App.tsx': { source: SOURCE, mutants } } }) });
  }
  return root;
}

const survived = [{ ...mutant('a', 2), status: 'Survived', mutatorName: 'Flip', replacement: '`a`\n  b' }];
const line = "- [ ] `src/App.tsx:2` Flip: `'a' b`";

/** Runs the command with a GitHub holding `comments`, and says what it wrote there. */
function post(mutants: object[] | null, comments: object[] = []) {
  vi.stubEnv('GITHUB_REPOSITORY', 'o/r');
  vi.spyOn(console, 'log').mockReturnValue();
  const api = vi.fn<Api>((method) => (method === 'GET' ? comments : null));
  expect(main(['7', 'abcdef0123456789'], app(mutants), api)).toBe(0);
  return api.mock.calls.filter(([method]) => method !== 'GET');
}

describe('what a stopped run found', () => {
  it('is posted as one comment listing each mutant no test caught', () => {
    const killed = { ...mutant('b', 1), status: 'Killed' };
    expect(post([...survived, killed])).toEqual([
      ['POST', 'repos/o/r/issues/7/comments', { body: body([line], 'abcdef0123456789') }],
    ]);
    expect(body([line], 'abcdef0123456789')).toBe(
      `${MARKER}\n**Mutation testing stopped at 30 minutes** on abcdef0123. ` +
        `It had found 1 mutant(s) that no test catches. Add or tighten a test for each.\n\n${line}`,
    );
  });

  it('lists what no test ran too, cuts long code and copes with what a mutant lacks', () => {
    const uncovered = { ...mutant('c', 1), status: 'NoCoverage', mutatorName: 'Drop', replacement: 'y'.repeat(200) };
    const bare = { id: 'd', status: 'Survived', mutatorName: 'Bare' };
    const [call] = post([uncovered, bare, { ...bare, location: {}, mutatorName: 'Empty' }]);
    const text = (call?.[2] as { body: string }).body;
    expect(text).toContain(`- [ ] \`src/App.tsx:1\` Drop: \`${'y'.repeat(100)}\`\n`);
    expect(text).toContain('- [ ] `src/App.tsx:undefined` Bare: ``');
    expect(text).toContain('- [ ] `src/App.tsx:undefined` Empty: ``');
  });

  it('copes with a file that lists no mutants', () => {
    const root = app(null);
    writeFiles(root, { [RESULTS]: JSON.stringify({ files: { 'src/App.tsx': { source: SOURCE } } }) });
    const log = vi.spyOn(console, 'log').mockReturnValue();
    expect(main(['7', 'abc'], root, vi.fn<Api>())).toBe(0);
    expect(log).toHaveBeenCalledWith('No surviving mutant to post.');
  });

  it('says how many it posted', () => {
    post(survived);
    expect(vi.mocked(console.log)).toHaveBeenCalledWith('Posted 1 surviving mutant(s) on the PR.');
  });

  it('rewrites the comment an earlier run posted', () => {
    const earlier = { id: 5, body: `${MARKER}\nold`, user: { login: 'github-actions[bot]' } };
    expect(post(survived, [earlier])[0]?.slice(0, 2)).toEqual(['PATCH', 'repos/o/r/issues/comments/5']);
  });

  it.each([
    ['every mutant was caught', [{ ...mutant('b', 1), status: 'Killed' }]],
    ['it left no results', null],
  ])('is not posted when %s', (_, mutants) => {
    expect(post(mutants)).toEqual([]);
  });

  it('is printed with a warning where the token cannot comment', () => {
    vi.stubEnv('GITHUB_REPOSITORY', 'o/r');
    const log = vi.spyOn(console, 'log').mockReturnValue();
    const api: Api = () => {
      throw new Error('HTTP 403');
    };
    expect(main(['7', 'abc'], app(survived), api)).toBe(0);
    expect(log).toHaveBeenCalledWith('::warning::Could not post the surviving mutants: Error: HTTP 403');
    expect(log).toHaveBeenLastCalledWith(body([line], 'abc'));
  });

  it('keeps under the size a comment may have, and counts the rest', () => {
    // One line that exactly fills what is left is kept.
    const room = MAX_CHARS - 100 - body([''], 'abc').length;
    expect(body(['z'.repeat(room)], 'abc')).not.toContain('more');
    expect(body(['z'.repeat(room + 1)], 'abc')).toContain('- and 1 more');
    const text = body(
      Array.from({ length: 2000 }, () => `- [ ] ${'x'.repeat(100)}`),
      'abc',
    );
    expect(text.length).toBeLessThan(MAX_CHARS);
    expect(text).toMatch(/- and \d+ more$/);
  });

  it('runs as a command only, posting through gh', async () => {
    expect(await importOnly('mutation/survivors.ts')).toBeUndefined();
    vi.spyOn(console, 'log').mockReturnValue();
    const api = vi.fn<Api>((method) => (method === 'GET' ? [] : null));
    const real = await import('../lib/comment.ts');
    vi.doMock('../lib/comment.ts', () => ({ ...real, ghApi: api }));
    const env = { APP_ROOT: app(survived), GITHUB_REPOSITORY: 'o/r' };
    expect(await runAsScript('mutation/survivors.ts', ['7', 'abc'], env)).toBe(0);
    vi.doUnmock('../lib/comment.ts');
    expect(api).toHaveBeenLastCalledWith('POST', 'repos/o/r/issues/7/comments', { body: body([line], 'abc') });
  });
});
