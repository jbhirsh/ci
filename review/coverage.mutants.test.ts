import { Readable } from 'node:stream';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { importOnly, runAsScript } from '../lib/test-script.ts';
import {
  commandLine,
  filesToRead,
  globToRegExp,
  main,
  toolCalls,
  unreadFiles,
} from './coverage.ts';
import type { ToolCall } from './coverage.ts';

const REPO = '/home/runner/work/sift/sift';
const RANGE = 'origin/main...HEAD';
const bash = (command: string, result = 'diff --git a/x b/x'): ToolCall => ({
  name: 'Bash',
  input: { command },
  result,
});
const own = (name: string, input: Record<string, unknown> = {}, result = 'diff'): ToolCall => ({
  name: `mcp__review__${name}`,
  input,
  result,
});
/** The files these calls leave unread, of `files`. */
const unread = (files: string[], ...calls: ToolCall[]) =>
  unreadFiles(files, calls, { repoDir: REPO });

describe('globToRegExp', () => {
  it('keeps `**/` to whole folders: no folder, or any number, never part of a name', () => {
    const re = globToRegExp('**/x');
    expect(re.test('x')).toBe(true);
    expect(re.test('a/b/x')).toBe(true);
    expect(re.test('abx')).toBe(false);
  });
});

describe('commandLine, on its edges', () => {
  it('turns away an empty line, and a line of one cd that goes nowhere', () => {
    for (const command of ['', '   ', '\n', 'cd', 'cd a b', 'cd /x && cd /y', 'cd /x | tail']) {
      expect(commandLine(command), JSON.stringify(command)).toBeNull();
    }
    expect(commandLine('cd /x extra && git diff')).toBeNull();
    expect(commandLine('cd /x | tail && git diff')).toBeNull();
  });

  it('ends a word at && and at a pipe with no space around it', () => {
    expect(commandLine('git log&&git diff')).toEqual({
      cd: null,
      commands: [
        ['git', 'log'],
        ['git', 'diff'],
      ],
      alone: false,
    });
    expect(commandLine('git diff|head&&git log')).toEqual({
      cd: null,
      commands: [['git', 'log']],
      alone: false,
    });
    expect(commandLine('git diff||git log')).toBeNull();
  });

  it('takes a line with a newline around it, which the shell runs the same', () => {
    expect(commandLine(`git diff ${RANGE}\n`)?.commands).toEqual([['git', 'diff', RANGE]]);
    expect(commandLine(`\ngit diff ${RANGE}`)?.commands).toEqual([['git', 'diff', RANGE]]);
  });
});

describe('what a command reads, on its edges', () => {
  // A file named like Stryker's own marker, so a result that holds a name
  // it shouldn't (an empty list swapped for one) shows as that file read.
  const marker = 'Stryker was here';

  it('reads nothing from commands that only look like a diff', () => {
    const files = [marker];
    for (const command of [
      'gh issue diff 188',
      'gh pr view 188',
      'gh pr diff 188 --stat',
      'gh pr diff 188 --name-status',
      'git pr diff',
      `echo diff ${RANGE}`,
      `cat show HEAD:${marker}`,
      'git log',
      `git diff ${RANGE}.. -- ${marker}x`,
      `git diff HEAD~1 HEAD -- ${marker}`,
      `git diff --stat ${RANGE}`,
      `git diff --name-only ${RANGE}`,
      `git show origin/main:${marker}`,
    ]) {
      expect(unread(files, bash(command)), command).toEqual(files);
    }
  });

  it('reads nothing from a listing that is not the PR, or has no listing flag', () => {
    const files = [marker];
    const opts = { repoDir: REPO, removed: files };
    for (const command of [
      `git log --name-status ${RANGE}`,
      `git diff -M ${RANGE} --stat -w`,
      `git diff --name-status HEAD~1 HEAD`,
      `git show --name-status ${RANGE}`,
      `cat diff --name-status ${RANGE}`,
      `git diff -w --name-status ${RANGE}`,
    ]) {
      expect(unreadFiles(files, [bash(command, `D\t${marker}`)], opts), command).toEqual(files);
    }
    // A stat whose output is not there at all (a pipe mixes others in).
    expect(
      unreadFiles(files, [bash(`git diff --stat ${RANGE} && git log`, ` ${marker} | 1 -`)], opts),
    ).toEqual(files);
  });

  it('takes a path only from after `--`, never the words before it', () => {
    const files = ['HEAD', 'src/a.ts'];
    expect(unread(files, bash('git diff origin/main HEAD -- src/a.ts'))).toEqual(['HEAD']);
    const opts = { repoDir: REPO, removed: files };
    expect(
      unreadFiles(files, [bash('git diff --name-status origin/main HEAD -- src/a.ts')], opts),
    ).toEqual(['HEAD']);
  });

  it('takes a path as the shell does: no leading ./ only, and any slashes after', () => {
    expect(unread(['ab.ts'], bash(`git diff ${RANGE} -- a./b.ts`))).toEqual(['ab.ts']);
    expect(unread(['src/a.ts'], bash(`git diff ${RANGE} -- src//`))).toEqual([]);
    expect(unread(['src/a.ts'], bash(`git diff ${RANGE} -- ./src/`))).toEqual([]);
  });

  it('reads show of HEAD only by its own revision, not any word five characters long', () => {
    expect(unread(['src/b.ts'], bash('git show abcdesrc/b.ts'))).toEqual(['src/b.ts']);
    expect(unread(['src/b.ts'], bash('git show HEAD:src/b.ts'))).toEqual([]);
  });

  it('knows the checkout through any trailing slashes', () => {
    const calls = [bash(`cd ${REPO}// && git diff ${RANGE} -- src/a.ts`)];
    expect(unread(['src/a.ts'], ...calls)).toEqual([]);
    const opts = { repoDir: `${REPO}//` };
    const read: ToolCall = { name: 'Read', input: { file_path: `${REPO}/src/a.ts` }, result: 'x' };
    expect(unreadFiles(['src/a.ts'], [read], opts)).toEqual([]);
    expect(unreadFiles(['src/a.ts'], [bash(`cd ${REPO}/ && git diff ${RANGE}`)], opts)).toEqual([]);
    const dotted: ToolCall = { name: 'Read', input: { file_path: 'a./b.ts' }, result: 'x' };
    expect(unread(['ab.ts'], dotted)).toEqual(['ab.ts']);
  });
});

describe('stat listings, on their edges', () => {
  const opts = { repoDir: REPO, removed: ['src/gone.ts'] };
  it('does not take the word false, or a half of the pattern, for a stat line', () => {
    const files = ['src/gone.ts'];
    for (const flag of ['--stat', '--numstat']) {
      const call = bash(`git diff ${flag} ${RANGE}`, 'false\n src/other.ts | 2 --');
      expect(unreadFiles(files, [call], opts), flag).toEqual(files);
    }
  });
});

describe("the reviewer's tools, on their edges", () => {
  it('reads show of HEAD whatever else the call carries, and only with a path', () => {
    expect(unread(['src/b.ts'], own('show', { ref: 'HEAD', path: 'src/b.ts', part: 1 }))).toEqual(
      [],
    );
    expect(unread(['undefined'], own('show', { ref: 'HEAD' }))).toEqual(['undefined']);
  });

  const part = (n: number, header = n, of = 3, extra: Partial<ToolCall> = {}): ToolCall => ({
    ...own('diff', { paths: ['src/a.ts'], part: n }, `Part ${header} of ${of} of this diff.\nx`),
    ...extra,
  });
  it('counts no part that failed, or came back as another part', () => {
    expect(unread(['src/a.ts'], part(1), part(2), part(3))).toEqual([]);
    expect(unread(['src/a.ts'], part(1), part(2), part(3, 3, 3, { failed: true }))).toEqual([
      'src/a.ts',
    ]);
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
    expect(
      main([execution], '  src/a.ts \n\n b.ts\r\n gen/x.ts\n c.ts\n d.ts\n', env, () => {}),
    ).toEqual(['b.ts', 'd.ts']);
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
    const listing = bash(`git diff --name-status ${RANGE}`, `D\t${marker}`);
    expect(unreadFiles([marker], [listing], { repoDir: REPO })).toEqual([marker]);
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
