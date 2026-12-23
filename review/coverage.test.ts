import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { filesToRead, globMatches, main, toolCalls, unreadFiles } from './coverage.ts';
import type { ToolCall } from './coverage.ts';

const REPO = '/home/runner/work/sift/sift';
/** A call of one of the reviewer's tools (tools.ts). */
const own = (name: string, input: Record<string, unknown> = {}, result = 'diff --git a/x b/x'): ToolCall => ({
  name: `mcp__review__${name}`,
  input,
  result,
});
/** A diff of the PR, whole or for these paths. */
const diff = (...paths: string[]) => own('diff', paths.length ? { paths } : {});
const read = (file_path: string, extra: Record<string, unknown> = {}): ToolCall => ({
  name: 'Read',
  input: { file_path, ...extra },
  result: '1\tx',
});
const changed = ['src/a.ts', 'src/b.ts', '__tests__/unit/a.test.ts'];
/** What each call alone counts as read. */
const readBy = (...calls: ToolCall[]) => {
  const unread = new Set(unreadFiles(changed, calls, { repoDir: REPO }));
  return changed.filter((f) => !unread.has(f));
};

describe('filesToRead', () => {
  it('drops lockfiles and binaries in any folder and case, keeps code, tests, fixtures and flows', () => {
    expect(
      filesToRead([
        'package-lock.json',
        'yarn.lock',
        'ios/Podfile.lock',
        'assets/icon.png',
        'assets/Splash.JPG',
        'a.jpeg',
        'assets/icon-source/front.svg',
        'src/utils/sorting.ts',
        '__tests__/unit/sorting.test.ts',
        '__tests__/fixtures/sessions/v8.json',
        '.maestro/10_sort_picker.yaml',
        'docs/package-lock.json.md',
        'src/not-package-lock.json',
        '',
      ]),
    ).toEqual([
      'src/utils/sorting.ts',
      '__tests__/unit/sorting.test.ts',
      '__tests__/fixtures/sessions/v8.json',
      '.maestro/10_sort_picker.yaml',
      'docs/package-lock.json.md',
      'src/not-package-lock.json',
    ]);
  });
});

describe('unreadFiles', () => {
  it('counts a diff for the files it names, not for a file that only starts the same', () => {
    expect(readBy(diff('src/a.ts', 'src/b.ts'))).toEqual(['src/a.ts', 'src/b.ts']);
    // A folder is no changed file's name: it covers none.
    expect(readBy(diff('src'))).toEqual([]);
  });

  it('reads nothing from an exclude pathspec, which the diff tool takes as a file name', () => {
    expect(readBy(diff(':!package-lock.json'))).toEqual([]);
  });

  it('reads nothing from a call that failed or never ran', () => {
    expect(readBy({ ...diff('src/a.ts'), failed: true })).toEqual([]);
    expect(readBy({ ...read(`${REPO}/src/a.ts`), failed: true })).toEqual([]);
  });

  it('counts output cut to a preview only once its saved full output was opened', () => {
    const cut = 'Output too large (80KB). Full output saved to: /tmp/out-1.txt\n\nPreview: diff --git ...';
    const call = own('diff', { paths: ['src/a.ts'] }, cut);
    expect(readBy(call)).toEqual([]);
    expect(readBy(call, read('/tmp/out-2.txt'))).toEqual([]);
    // Too long for one Read: read in parts.
    expect(readBy(call, read('/tmp/out-1.txt', { offset: 1, limit: 100 }))).toEqual(['src/a.ts']);
    expect(readBy(call, { ...read('/tmp/out-1.txt'), failed: true })).toEqual([]);
    expect(readBy(call, read('/tmp/out-1.txt'))).toEqual(['src/a.ts']);
    expect(readBy({ ...call, result: '<persisted-output>\nno path' })).toEqual([]);
    // The path comes from the header, not from a diff line that quotes one.
    const quoted = `<persisted-output>\nPreview:\n${'+x\n'.repeat(200)}+// saved to: /tmp/out-1.txt`;
    expect(readBy({ ...call, result: quoted }, read('/tmp/out-1.txt'))).toEqual([]);
  });

  it('judges a whole diff that merely contains the cut-off words as whole', () => {
    // The checker's own diff quotes them; it must still count as read.
    const quoting =
      'diff --git a/scripts/reviewCoverage.ts\n+const CUT_OFF = /^(<persisted-output>|Output too large)/i;\n+const SAVED_TO = /saved to:?\\s*(\\S+)/i;';
    expect(readBy(own('diff', { paths: ['src/a.ts'] }, quoting))).toEqual(['src/a.ts']);
  });

  it('counts a whole Read of the file, by absolute or relative path, but not a part of it', () => {
    expect(readBy(read(`${REPO}/src/a.ts`), read('./src/b.ts'))).toEqual(['src/a.ts', 'src/b.ts']);
    expect(unreadFiles(changed, [read(`${REPO}/src/a.ts`)], { repoDir: `${REPO}/` })).toEqual([
      'src/b.ts',
      '__tests__/unit/a.test.ts',
    ]);
    expect(readBy(read(`${REPO}/src/a.ts`, { offset: 10 }))).toEqual([]);
    expect(readBy(read(`${REPO}/src/a.ts`, { limit: 10 }))).toEqual([]);
  });

  it('ignores other tools, a Bash command among them, and calls without a path', () => {
    expect(
      readBy(
        { name: 'Grep', input: { pattern: 'x', path: 'src/a.ts' } },
        { name: 'Glob', input: { paths: ['src/a.ts'], file_path: 'src/a.ts' } },
        { name: 'Bash', input: { command: 'git diff origin/main...HEAD' }, result: 'diff --git a/x b/x' },
        { name: 'Read', input: {} },
      ),
    ).toEqual([]);
  });

  it("runs the tests of #188's review: source read, tests and fixtures skipped", () => {
    const files = ['src/utils/sorting.ts', '__tests__/unit/sorting.test.ts', '__tests__/fixtures/sessions/v8.json'];
    const calls = [own('diff_stat'), diff('src/utils/sorting.ts', 'src/types/index.ts')];
    expect(unreadFiles(files, calls, { repoDir: REPO })).toEqual([
      '__tests__/unit/sorting.test.ts',
      '__tests__/fixtures/sessions/v8.json',
    ]);
  });
});

describe('toolCalls', () => {
  it('finds each tool use in the SDK messages and pairs it with its result', () => {
    const execution = [
      { type: 'system', subtype: 'init' },
      {
        type: 'assistant',
        message: {
          content: [
            { type: 'text', text: 'Reading.' },
            {
              type: 'tool_use',
              id: 't1',
              name: 'Bash',
              input: { command: 'git diff -- src/a.ts' },
            },
            { type: 'tool_use', id: 't2', name: 'Read', input: { file_path: '/r/src/b.ts' } },
            { type: 'tool_use', id: 't4', name: 'Bash', input: { command: 'git diff $(x)' } },
            { type: 'tool_use', id: 't5', name: 'Bash', input: { command: 'cancelled' } },
          ],
        },
        // The action's copy of the input, with the cd prefix: not a tool use.
        wire_tool_inputs: { t1: { command: 'cd /r && git diff -- src/a.ts' } },
      },
      {
        type: 'user',
        message: {
          content: [
            {
              type: 'tool_result',
              tool_use_id: 't1',
              content: [{ type: 'text', text: 'diff --git a' }, { type: 'image' }],
            },
            { type: 'tool_result', tool_use_id: 't2', content: 'line 1' },
            { type: 'tool_result', tool_use_id: 't4', content: "can't be checked", is_error: true },
          ],
        },
      },
      {
        type: 'assistant',
        message: {
          content: [{ type: 'tool_use', id: 't3', name: 'Bash', input: { command: 'ls' } }],
        },
      },
      {
        type: 'user',
        message: { content: [{ type: 'tool_result', tool_use_id: 't3', content: { odd: true } }] },
      },
      { type: 'tool_use', name: 'Bash' },
      null,
      'text',
    ];
    expect(toolCalls(execution)).toEqual([
      {
        name: 'Bash',
        input: { command: 'git diff -- src/a.ts' },
        result: 'diff --git a\n',
        failed: false,
      },
      { name: 'Read', input: { file_path: '/r/src/b.ts' }, result: 'line 1', failed: false },
      {
        name: 'Bash',
        input: { command: 'git diff $(x)' },
        result: "can't be checked",
        failed: true,
      },
      { name: 'Bash', input: { command: 'cancelled' }, failed: true },
      { name: 'Bash', input: { command: 'ls' }, result: '', failed: false },
    ]);
  });

  it('gives no calls for something that is not an execution file', () => {
    expect(toolCalls(undefined)).toEqual([]);
    expect(toolCalls('text')).toEqual([]);
    expect(toolCalls({})).toEqual([]);
  });
});

describe('skip globs', () => {
  it("leaves out the app's generated files, by glob", () => {
    expect(
      filesToRead(
        ['src/gql/graphql.ts', 'src/gql/deep/x.ts', 'src/gqlx.ts', 'rules-text/a.txt', 'b.ts'],
        ['src/gql/**', 'rules-text/*.txt'],
      ),
    ).toEqual(['src/gqlx.ts', 'b.ts']);
    expect(unreadFiles(['src/gql/a.ts', 'b.ts'], [], { repoDir: REPO, skip: ['src/gql/**'] })).toEqual(['b.ts']);
  });

  it('matches globs against whole paths', () => {
    expect(globMatches('src/*.ts', 'src/a.ts')).toBe(true);
    expect(globMatches('src/*.ts', 'src/a/b.ts')).toBe(false);
    expect(globMatches('**/x.ts', 'x.ts')).toBe(true);
    expect(globMatches('**/x.ts', 'a/b/x.ts')).toBe(true);
    expect(globMatches('a/**', 'a/b/c')).toBe(true);
    expect(globMatches('a?.ts', 'ab.ts')).toBe(true);
    expect(globMatches('a?.ts', 'a/.ts')).toBe(false);
    expect(globMatches('a.(b)+.ts', 'a.(b)+.ts')).toBe(true);
    expect(globMatches('a.ts', 'axts')).toBe(false);
  });
});

describe('carried-over files', () => {
  it('need no reading, while every other file still does', () => {
    const calls = [diff('src/a.ts')];
    expect(unreadFiles(changed, calls, { repoDir: REPO, carried: ['src/b.ts'] })).toEqual(['__tests__/unit/a.test.ts']);
    expect(unreadFiles(changed, [], { repoDir: REPO, carried: ['src/b.ts', 'gone.ts'] })).toEqual([
      'src/a.ts',
      '__tests__/unit/a.test.ts',
    ]);
    expect(unreadFiles(changed, [], { repoDir: REPO, carried: changed })).toEqual([]);
  });
});

describe('deleted files', () => {
  const files = ['src/a.ts', 'src/gone.ts', 'src/old.test.ts'];
  const removed = ['src/gone.ts', 'src/old.test.ts'];
  /** What the calls count as read, with gone.ts and old.test.ts deleted. */
  const covered = (...calls: ToolCall[]) => {
    const unread = new Set(unreadFiles(files, calls, { repoDir: REPO, removed }));
    return files.filter((f) => !unread.has(f));
  };
  const list = (result: string) => own('diff_list', {}, result);
  const stat = (result: string) => own('diff_stat', {}, result);

  it('are covered by the listing of the PR', () => {
    expect(covered(list('M\tsrc/a.ts\nD\tsrc/gone.ts\nD\tsrc/old.test.ts'))).toEqual(removed);
  });

  it('are covered by a stat whose output shows them by their whole path', () => {
    const whole = [
      ' src/a.ts        |  2 +-',
      ' src/gone.ts     | 50 ------',
      ' src/old.test.ts | 12 --',
      ' 3 files changed, 1 insertion(+), 63 deletions(-)',
    ].join('\n');
    expect(covered(stat(whole))).toEqual(removed);
    // The output's first line may come back with its leading space trimmed.
    expect(covered(stat('src/gone.ts | 50 ---'))).toEqual(['src/gone.ts']);
  });

  it("aren't covered by a stat that doesn't show their whole path", () => {
    // --stat shortens a long path; that line could be any file.
    expect(covered(stat(' .../gone.ts | 50 ---\n .../old.test.ts | 12 --'))).toEqual([]);
    // A stat cut to a preview counts for nothing, even once its saved file is opened.
    const cut = 'Output too large (80KB). Full output saved to: /tmp/s.txt\n\n src/gone.ts | 50 ---';
    expect(covered(stat(cut), read('/tmp/s.txt'))).toEqual([]);
  });

  it('are still covered by a full read of their diff', () => {
    expect(covered(diff('src/gone.ts'))).toEqual(['src/gone.ts']);
  });

  it("aren't covered by a listing that failed", () => {
    expect(covered({ ...list('D\tsrc/gone.ts'), failed: true })).toEqual([]);
  });

  it('count a cut-off listing only once its saved output was opened', () => {
    const listing = list('Output too large (80KB). Full output saved to: /tmp/out-9.txt\n\nPreview: D\tx');
    expect(covered(listing)).toEqual([]);
    expect(covered(listing, read('/tmp/out-9.txt'))).toEqual(removed);
  });

  it('are covered only when deleted: a listing reads no kept file', () => {
    expect(unreadFiles(files, [list('M\tsrc/a.ts')], { repoDir: REPO })).toEqual(files);
  });

  it("run as BoardGames #307's did: the deleted files listed, the rest read", () => {
    const pr = [
      'src/data/wishlist.ts',
      'src/__tests__/useSuggestions.test.tsx',
      'src/__tests__/useLinkToken.test.tsx',
      'src/__tests__/mergeWishlist.test.ts',
      'src/context/GamesContext.tsx',
    ];
    const calls = [own('diff_stat'), own('diff_list'), diff('src/context/GamesContext.tsx')];
    expect(unreadFiles(pr, calls, { repoDir: REPO })).toEqual(pr.slice(0, 4));
    expect(unreadFiles(pr, calls, { repoDir: REPO, removed: pr.slice(0, 4) })).toEqual([]);
  });
});

describe('main', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'coverage-'));
  const file = (name: string, value: unknown) => {
    const full = path.join(dir, name);
    writeFileSync(full, typeof value === 'string' ? value : JSON.stringify(value));
    return full;
  };
  const pass = file('pass.json', [
    {
      type: 'assistant',
      message: {
        content: [
          {
            type: 'tool_use',
            id: 'a',
            name: 'mcp__review__diff',
            input: { paths: ['a.ts'] },
          },
        ],
      },
    },
    {
      type: 'user',
      message: { content: [{ type: 'tool_result', tool_use_id: 'a', content: 'diff' }] },
    },
  ]);

  it('reads the changed files from stdin and the passes from their files', () => {
    const warn = [] as string[];
    const env = { REPO_DIR: REPO, SKIP: 'gen/**\n\n' };
    expect(main([pass], 'a.ts\n b.ts \n\ngen/x.ts\n', env, (m) => warn.push(m))).toEqual(['b.ts']);
    expect(warn).toEqual([]);
  });

  it('counts an unreadable execution file as a pass that read nothing', () => {
    const warn = [] as string[];
    const broken = file('broken.json', '{');
    expect(main([broken, path.join(dir, 'missing.json')], 'a.ts\n', {}, (m) => warn.push(m))).toEqual(['a.ts']);
    expect(warn).toHaveLength(2);
  });

  it('takes the carried-over files from CARRIED', () => {
    expect(main([], 'a.ts\nb.ts\n', { CARRIED: 'b.ts\n\n' }, () => {})).toEqual(['a.ts']);
  });

  it('takes the deleted files from REMOVED', () => {
    const listing = file('listing.json', [
      {
        type: 'assistant',
        message: {
          content: [
            {
              type: 'tool_use',
              id: 'l',
              name: 'mcp__review__diff_list',
              input: {},
            },
          ],
        },
      },
      {
        type: 'user',
        message: { content: [{ type: 'tool_result', tool_use_id: 'l', content: 'D\tb.ts' }] },
      },
    ]);
    expect(main([listing], 'a.ts\nb.ts\n', { REMOVED: 'b.ts\n\n' }, () => {})).toEqual(['a.ts']);
    expect(main([listing], 'a.ts\nb.ts\n', {}, () => {})).toEqual(['a.ts', 'b.ts']);
  });
});

describe("the reviewer's tools", () => {
  it('count a diff of the PR, whole or for the files named', () => {
    expect(readBy(own('diff'))).toEqual(changed);
    expect(readBy(own('diff', { paths: ['src/a.ts'] }))).toEqual(['src/a.ts']);
  });
  it('count show of HEAD only, the file as the PR leaves it', () => {
    expect(readBy(own('show', { ref: 'HEAD', path: 'src/b.ts' }))).toEqual(['src/b.ts']);
    expect(readBy(own('show', { ref: 'origin/main', path: 'src/b.ts' }))).toEqual([]);
  });
  it('count nothing from a call that failed, or a listing of kept files', () => {
    expect(readBy({ ...own('diff'), failed: true })).toEqual([]);
    expect(readBy(own('diff_list'), own('diff_stat'), own('log'), own('pr'))).toEqual([]);
  });
  it('cover a deleted file with a listing, and a stat that shows its whole path', () => {
    const files = ['src/gone.ts', 'src/kept.ts'];
    const opts = { repoDir: REPO, removed: ['src/gone.ts'] };
    expect(unreadFiles(files, [own('diff_list', {}, 'D\tsrc/gone.ts')], opts)).toEqual(['src/kept.ts']);
    const stat = own('diff_stat', {}, ' src/gone.ts | 4 ----');
    expect(unreadFiles(files, [stat], opts)).toEqual(['src/kept.ts']);
  });
  it('count a cut-off diff only once its saved output was opened', () => {
    const saved = '/tmp/config/projects/x/tool-results/mcp-review-diff-1.txt';
    const cut = own('diff', {}, `<persisted-output>\nOutput too large. Full output saved to: ${saved}`);
    expect(readBy(cut)).toEqual([]);
    expect(readBy(cut, read(saved))).toEqual(changed);
  });
  it('count a diff read in parts once every part came back, and not before', () => {
    const part = (n: number, of = 3, paths = ['src/a.ts']) =>
      own('diff', { paths, part: n }, `Part ${n} of ${of} of this diff.\ndiff --git`);
    expect(readBy(part(1), part(3))).toEqual([]);
    expect(readBy(part(1), part(2), part(3))).toEqual(['src/a.ts']);
    // Parts of another split, or of another file, don't add up.
    expect(readBy(part(1), part(2), part(3, 4))).toEqual([]);
    expect(readBy(part(1), part(2), part(3, 3, ['src/b.ts']))).toEqual([]);
    // A part whose header doesn't say what it was asked for counts for nothing.
    expect(readBy(part(1), part(2), { ...part(3), result: 'diff --git' })).toEqual([]);
    // Nor one whose header isn't its first line.
    expect(readBy(part(1), part(2), { ...part(3), result: `+x\n${part(3).result}` })).toEqual([]);
    // A part the SDK cut after all reads nothing.
    const cut = { ...part(2), result: 'Part 2 of 3 of this diff.\n<persisted-output>' };
    expect(readBy(part(1), cut, part(3))).toEqual([]);
    const mentions = { ...part(2), result: 'Part 2 of 3 of this diff.\n+// Output too large' };
    expect(readBy(part(1), mentions, part(3))).toEqual(['src/a.ts']);
    // The follow-up's one call naming every unread file covers them all,
    // once every part is read.
    const all = ['src/a.ts', 'src/b.ts', '__tests__/unit/a.test.ts'];
    expect(readBy(part(1, 2, all), part(2, 2, all))).toEqual(changed);
    expect(readBy(part(1, 2, all))).toEqual([]);
    // The notice that a diff is too long reads nothing.
    expect(readBy({ ...own('diff'), result: 'This diff is 90000 characters', failed: true })).toEqual([]);
  });
});
