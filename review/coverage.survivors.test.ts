import { describe, expect, it } from 'vitest';
import { commandLine, filesToRead, toolCalls, unreadFiles } from './coverage.ts';
import type { ToolCall } from './coverage.ts';

const REPO = '/home/runner/work/sift/sift';
const RANGE = 'origin/main...HEAD';
const FILE = 'src/gone.ts';
const bash = (command: string, result = 'diff --git a/x b/x'): ToolCall => ({
  name: 'Bash',
  input: { command },
  result,
});

describe('filesToRead, what may be skipped', () => {
  it('skips lockfiles and binaries by their whole name, whatever the case', () => {
    expect(
      filesToRead([
        'a.png.txt',
        'f.woff',
        'f.woff2',
        'x.mov.ts',
        'a/Package-Lock.JSON',
        'a/my-package-lock.json',
        'img.JPEG',
        'img.jpg',
      ]),
    ).toEqual(['a.png.txt', 'x.mov.ts', 'a/my-package-lock.json']);
  });
});

describe('a listing of deleted files, and the flags it may carry', () => {
  const listed = (flag: string) =>
    unreadFiles([FILE], [bash(`git diff --name-status ${flag} ${RANGE}`, `D\t${FILE}`)], {
      repoDir: REPO,
      removed: [FILE],
    });
  it.each([
    '-M',
    '-M50',
    '-M50%',
    '-M100',
    '-C',
    '-C20',
    '-C20%',
    '-C100%',
    '--find-renames',
    '--find-renames=50',
    '--find-renames=50%',
    '--find-renames=100',
    '--find-copies',
    '--find-copies=50',
    '--find-copies=5%',
    '--find-copies=100',
    '--no-renames',
    '-z',
    '--no-color',
    '--color=never',
    '--no-ext-diff',
    '--diff-filter=D',
    '--diff-filter=AD',
  ])('lists with %s', (flag) => {
    expect(listed(flag)).toEqual([]);
  });
  it.each(['--z', '--x-M', '--diff-filter=A', '--find-renames=x', '-Mx', '-C5x', '-w'])(
    'does not trust a listing with %s',
    (flag) => {
      expect(listed(flag)).toEqual([FILE]);
    },
  );
});

describe('a cut-off output', () => {
  const read = (path: string): ToolCall => ({
    name: 'Read',
    input: { file_path: path, offset: 1, limit: 10 },
    result: 'x',
  });
  const cutBy = (header: string) =>
    unreadFiles(['a.ts'], [read('/tmp/out.txt'), bash(`git diff ${RANGE}`, header)], {
      repoDir: REPO,
    });
  it('counts a diff whose saved copy was read, however the header words it', () => {
    expect(cutBy('<persisted-output>\nsaved to: /tmp/out.txt')).toEqual([]);
    expect(cutBy('<persisted-output>\nsaved to /tmp/out.txt')).toEqual([]);
    expect(cutBy('<persisted-output>\nsaved to:    /tmp/out.txt')).toEqual([]);
    expect(cutBy('<persisted-output>\nsaved to:\n/tmp/out.txt')).toEqual([]);
  });
  it('counts nothing from a cut-off output whose copy was not read, even after blanks', () => {
    expect(cutBy('<persisted-output>\nsaved to: /tmp/other.txt')).toEqual(['a.ts']);
    expect(cutBy('  \n<persisted-output>\nsaved to: /tmp/zz.txt')).toEqual(['a.ts']);
    expect(cutBy('\t Output too large\nsaved to: /tmp/zz.txt')).toEqual(['a.ts']);
  });
});

describe('commandLine, empty stages and cd', () => {
  it('turns away a line with an empty command in it', () => {
    expect(commandLine('git diff && && git log')).toBeNull();
    expect(commandLine('git log || git diff')).toBeNull();
    expect(commandLine('git log | | tail')).toBeNull();
  });
  it('turns away a line with a cd after the first command', () => {
    expect(commandLine('cd /a && git log && cd /b')).toBeNull();
    expect(commandLine('git diff && cd /y')).toBeNull();
    expect(commandLine('git log && cd /y && git diff')).toBeNull();
  });
});

describe('a diff read in parts', () => {
  it('counts a diff of more than nine parts once all are read', () => {
    const total = 12;
    const calls: ToolCall[] = Array.from({ length: total }, (_, i) => ({
      name: 'mcp__review__diff',
      input: { part: i + 1 },
      result: `Part ${i + 1} of ${total} of this diff.\ndiff --git a/a.ts b/a.ts`,
    }));
    expect(unreadFiles(['a.ts'], calls, { repoDir: REPO })).toEqual([]);
    expect(unreadFiles(['a.ts'], calls.slice(0, 11), { repoDir: REPO })).toEqual(['a.ts']);
  });
});

describe('toolCalls, results by their own type', () => {
  it('reads a result only from a tool_result node', () => {
    const calls = toolCalls([
      { type: 'tool_use', id: 't1', name: 'Bash', input: { command: 'x' } },
      { type: 'text', tool_use_id: 't1', content: 'stray' },
    ]);
    expect(calls).toEqual([{ name: 'Bash', input: { command: 'x' }, failed: true }]);
  });
});
