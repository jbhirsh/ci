import { Readable } from 'node:stream';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { importOnly, runAsScript } from '../lib/test-script.ts';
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
/** The files these calls leave unread, of `files`. */
const unread = (files: string[], ...calls: ToolCall[]) => unreadFiles(files, calls, { repoDir: REPO });

describe('globMatches', () => {
  it('keeps `**/` to whole folders: no folder, or any number, never part of a name', () => {
    expect(globMatches('**/x', 'x')).toBe(true);
    expect(globMatches('**/x', 'a/b/x')).toBe(true);
    expect(globMatches('**/x', 'abx')).toBe(false);
  });
});

describe('what a tool call reads, on its edges', () => {
  // A file named like Stryker's own marker, so a result that holds a name
  // it shouldn't (an empty list swapped for one) shows as that file read.
  const marker = 'Stryker was here';

  it('reads nothing from tools that show no file, or from a diff of other paths', () => {
    const files = [marker];
    for (const call of [
      own('log'),
      own('pr'),
      own('commit'),
      own('diff_stat'),
      own('show', { ref: 'origin/main', path: marker }),
      diff(`${marker}x`),
    ]) {
      expect(unread(files, call), call.name).toEqual(files);
    }
  });

  it('knows the checkout through any trailing slashes', () => {
    const opts = { repoDir: `${REPO}//` };
    const read: ToolCall = { name: 'Read', input: { file_path: `${REPO}/src/a.ts` }, result: 'x' };
    expect(unreadFiles(['src/a.ts'], [read], opts)).toEqual([]);
    const dotted: ToolCall = { name: 'Read', input: { file_path: 'a./b.ts' }, result: 'x' };
    expect(unread(['ab.ts'], dotted)).toEqual(['ab.ts']);
  });
});

describe('stat listings, on their edges', () => {
  it('does not take the word false, or a half of the pattern, for a stat line', () => {
    const files = ['src/gone.ts'];
    const call = own('diff_stat', {}, 'false\n src/other.ts | 2 --');
    expect(unreadFiles(files, [call], { repoDir: REPO, removed: files })).toEqual(files);
  });
});

describe("the reviewer's tools, on their edges", () => {
  it('reads show of HEAD whatever else the call carries, and only with a path', () => {
    expect(unread(['src/b.ts'], own('show', { ref: 'HEAD', path: 'src/b.ts', part: 1 }))).toEqual([]);
    expect(unread(['undefined'], own('show', { ref: 'HEAD' }))).toEqual(['undefined']);
  });

  const part = (n: number, header = n, of = 3, extra: Partial<ToolCall> = {}): ToolCall => ({
    ...own('diff', { paths: ['src/a.ts'], part: n }, `Part ${header} of ${of} of this diff.\nx`),
    ...extra,
  });
  it('counts no part that failed, or came back as another part', () => {
    expect(unread(['src/a.ts'], part(1), part(2), part(3))).toEqual([]);
    expect(unread(['src/a.ts'], part(1), part(2), part(3, 3, 3, { failed: true }))).toEqual(['src/a.ts']);
    // Asked for part 9, told it is part 2: not the part 2 that is missing.
    expect(unread(['src/a.ts'], part(1), part(3), part(9, 2))).toEqual(['src/a.ts']);
  });
  it('counts a diff with no parts at all for nothing', () => {
    expect(unread(['src/a.ts'], part(0, 0, 0))).toEqual(['src/a.ts']);
  });
});

describe('toolCalls, on malformed messages', () => {
  it('takes only a well-formed tool_use, and pairs only a well-formed tool_result', () => {
    const calls = toolCalls([
      { type: 'tool_use', id: 'a', name: 'Bash', input: { command: 'x' } },
      { type: 'tool_use', id: 'b', name: 7, input: {} },
      { type: 'tool_use', id: 'c', name: 'Read' },
      { type: 'tool_use', id: 'd', name: 'Read', input: null },
      { type: 'tool_use', id: 'e', name: 'Read', input: 'text' },
      { id: 'f', name: 'Read', input: {} },
      { type: 'text', tool_use_id: 'a', content: 'WRONG', is_error: false },
      null,
      7,
      'text',
    ]);
    expect(calls).toEqual([{ name: 'Bash', input: { command: 'x' }, failed: true }]);
  });

  it('joins a result in parts by their text, and counts anything else as empty', () => {
    const [call] = toolCalls([
      { type: 'tool_use', id: 'a', name: 'Bash', input: {} },
      {
        type: 'tool_result',
        tool_use_id: 'a',
        content: ['plain', null, { text: 'one' }, { text: 5 }, {}, 3, { text: 'two' }],
      },
    ]);
    expect(call.result).toBe('\n\none\n\n\n\ntwo');
    expect(call.failed).toBe(false);
  });
});

describe('main, on its environment', () => {
  const pass = [
    {
      type: 'tool_use',
      id: 'a',
      name: 'Read',
      input: { file_path: `${process.cwd()}/src/a.ts` },
    },
    { type: 'tool_result', tool_use_id: 'a', content: 'x' },
  ];
  const execution = (() => {
    const file = `${process.env.TMPDIR ?? '/tmp'}/coverage-main-${process.pid}.json`;
    return file;
  })();

  it('trims the changed files, and each line of SKIP, CARRIED and REMOVED', async () => {
    const { writeFileSync } = await import('node:fs');
    writeFileSync(execution, JSON.stringify(pass));
    const env = { SKIP: '  gen/**  \n', CARRIED: '\tc.ts \n', REMOVED: '  d.ts\n' };
    expect(main([execution], '  src/a.ts \n\n b.ts\r\n gen/x.ts\n c.ts\n d.ts\n', env, () => {})).toEqual([
      'b.ts',
      'd.ts',
    ]);
  });

  it('judges a Read against REPO_DIR, or the working directory without one', async () => {
    const { writeFileSync } = await import('node:fs');
    writeFileSync(execution, JSON.stringify(pass));
    expect(main([execution], 'src/a.ts\n', {}, () => {})).toEqual([]);
    expect(main([execution], 'src/a.ts\n', { REPO_DIR: '' }, () => {})).toEqual([]);
    expect(main([execution], 'src/a.ts\n', { REPO_DIR: '/other' }, () => {})).toEqual(['src/a.ts']);
  });
});

describe('the command line', () => {
  afterEach(() => vi.restoreAllMocks());
  const run = async (stdin: string, args: string[], env: Record<string, string>) => {
    vi.spyOn(process, 'stdin', 'get').mockReturnValue(Readable.from([stdin]) as never);
    const out: string[] = [];
    const err: string[] = [];
    vi.spyOn(process.stdout, 'write').mockImplementation((chunk) => {
      out.push(String(chunk));
      return true;
    });
    vi.spyOn(process.stderr, 'write').mockImplementation((chunk) => {
      err.push(String(chunk));
      return true;
    });
    const code = await runAsScript(new URL('./coverage.ts', import.meta.url).pathname, args, env);
    return { code, out: out.join(''), err: err.join('') };
  };

  it('prints each unread file on a line, and the warning of a file it cannot read', async () => {
    const result = await run('a.ts\nb.ts\n', ['/nonexistent/execution.json'], {});
    expect(result.out).toBe('a.ts\nb.ts\n');
    expect(result.err).toBe('Could not read the execution file /nonexistent/execution.json.\n');
  });

  it('prints nothing when every file was read', async () => {
    const result = await run('a.ts\n', [], { CARRIED: 'a.ts' });
    expect(result.out).toBe('');
  });
});

describe('the files a listing covers, by default', () => {
  it('covers none when the PR deletes none', () => {
    const marker = 'Stryker was here';
    expect(unread([marker], own('diff_list', {}, `D\t${marker}`))).toEqual([marker]);
  });
});

describe('importing the module', () => {
  afterEach(() => vi.restoreAllMocks());
  it('runs nothing: its command line is for running it as a script', async () => {
    vi.spyOn(process, 'stdin', 'get').mockReturnValue(Readable.from(['a.ts\n']) as never);
    const write = vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
    await importOnly(new URL('./coverage.ts', import.meta.url).pathname);
    expect(write).not.toHaveBeenCalled();
  });
});

describe('filesToRead', () => {
  it('lets every file through when none is skippable and no glob is given', () => {
    expect(filesToRead(['Stryker was here', 'a.ts'])).toEqual(['Stryker was here', 'a.ts']);
  });
});
