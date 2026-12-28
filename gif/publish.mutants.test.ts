// publish.ts edges publish.test.ts leaves: git options, retry limit, odd
// markers.

import { mkdtempSync, readdirSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { repos } from './test-repos.ts';
import type { Gh, Git, Published } from './publish.ts';

// Loaded afresh for each test, or Stryker would miss changes to its constants.
let attachToPr: (typeof import('./publish.ts'))['attachToPr'];
let gitIn: (typeof import('./publish.ts'))['gitIn'];
let isAutomatic: (typeof import('./publish.ts'))['isAutomatic'];
let markdownTable: (typeof import('./publish.ts'))['markdownTable'];
let publishFiles: (typeof import('./publish.ts'))['publishFiles'];
let repoFromRemote: (typeof import('./publish.ts'))['repoFromRemote'];
let sizeNote: (typeof import('./publish.ts'))['sizeNote'];
let staleNote: (typeof import('./publish.ts'))['staleNote'];
let withBlock: (typeof import('./publish.ts'))['withBlock'];
beforeEach(async () => {
  vi.resetModules();
  ({ attachToPr, gitIn, isAutomatic, markdownTable, publishFiles, repoFromRemote, sizeNote, staleNote, withBlock } =
    await import('./publish.ts'));
});

const S = '<!-- pr-gif:a -->';
const E = '<!-- /pr-gif:a -->';

/** `git` that notes each call, and gives each push's answer from `push`. */
function watched(real: Git, push?: (n: number) => ReturnType<Git>) {
  const calls: { args: string[]; options: Parameters<Git>[1] }[] = [];
  let pushes = 0;
  const git: Git = (args, options) => {
    calls.push({ args, options });
    if (args[0] === 'push' && push) return push(++pushes);
    return real(args, options);
  };
  return { git, calls, pushes: () => calls.filter((c) => c.args[0] === 'push').length };
}

describe('repoFromRemote', () => {
  it("doesn't take a local proxy's address from the middle of another URL", () => {
    expect(() => repoFromRemote('ssh+http://127.0.0.1:1/git/o/n')).toThrow("isn't a GitHub");
  });
});

describe('markdownTable and sizeNote', () => {
  it('has no Before | After table when every scenario is side by side', () => {
    const joined: Published = {
      name: 'a',
      before: null,
      after: null,
      sideBySide: 'pr-gif/a/a-side-by-side.gif',
    };
    expect(markdownTable('o/r', 'c', [joined])).toBe(
      [
        '| Scenario | Before / After |',
        '|---|---|',
        '| a | <img src="https://raw.githubusercontent.com/o/r/c/pr-gif/a/a-side-by-side.gif" width="800"> |',
      ].join('\n'),
    );
  });

  it('counts a whole megabyte as one', () => {
    expect(sizeNote('a.gif', 1024 * 1024)).toBe('pr-gif: a.gif is 1.0 MB');
    expect(sizeNote('a.gif', 1024 * 1024 - 1)).toBe('pr-gif: a.gif is 1024 KB');
  });
});

describe('publishFiles', () => {
  it('lets a failed fetch, push and ls-remote through to its own handling', () => {
    const { app, gif } = repos();
    const real = gitIn(app);
    const w = watched(real, () => ({ status: 1, stdout: '', stderr: 'denied' }));
    expect(() =>
      publishFiles(w.git, [['7/a.gif', gif]], {
        message: 'm',
        branch: 'pics',
        push: true,
        log: () => {},
      }),
    ).toThrow('denied');
    const by = (name: string) => w.calls.filter((c) => c.args[0] === name);
    expect(by('fetch')[0].options).toEqual({ allowFail: true });
    expect(by('push')[0].options).toEqual({ allowFail: true });
    expect(by('ls-remote')[0].args).toEqual(['ls-remote', 'origin', 'refs/heads/pics']);
    expect(by('ls-remote')[0].options).toEqual({ allowFail: true });
  });

  const refusing = (n: number): ReturnType<Git> => ({ status: 1, stdout: '', stderr: `no ${n}` });
  it('gives up at once on a new branch', () => {
    const { app, gif } = repos();
    const fresh = watched(gitIn(app), refusing);
    expect(() =>
      publishFiles(fresh.git, [['7/a.gif', gif]], {
        message: 'm',
        branch: 'pics',
        push: true,
        log: () => {},
      }),
    ).toThrow(/failed \(no 1\)/);
    expect(fresh.pushes()).toBe(1);
  });

  it('gives up at once on a branch that has not moved', () => {
    const { app, gif } = repos();
    const real = gitIn(app);
    publishFiles(real, [['7/a.gif', gif]], {
      message: 'm',
      branch: 'pics',
      push: true,
      log: () => {},
    });
    const existing = watched(real, refusing);
    expect(() =>
      publishFiles(existing.git, [['7/b.gif', gif]], {
        message: 'm',
        branch: 'pics',
        push: true,
        log: () => {},
      }),
    ).toThrow(/failed \(no 1\)/);
    expect(existing.pushes()).toBe(1);
  });

  it('tries three times on a branch that keeps moving, then says how the last failed', () => {
    const { app, gif, land } = repos();
    const real = gitIn(app);
    let moves = 0;
    const w = watched(real, (n) => {
      moves += 1;
      land('pics', [`x/${n}.gif`], n > 1);
      return { status: 1, stdout: '', stderr: `${'E'.repeat(100)}${'X'.repeat(400)}\n` };
    });
    const logs: string[] = [];
    expect(() =>
      publishFiles(w.git, [['7/a.gif', gif]], {
        message: 'm',
        branch: 'pics',
        push: true,
        log: (l) => logs.push(l),
      }),
    ).toThrow(new RegExp(`failed \\(X{400}\\); push it with: git push origin [0-9a-f]{40}:refs/heads/pics$`));
    expect(w.pushes()).toBe(3);
    expect(moves).toBe(3);
    expect(logs).toEqual(Array(2).fill('pr-gif: pics moved on; adding the GIFs to its new tip…'));
  });

  it("falls back on a failed push's stdout, trimmed", () => {
    const { app, gif } = repos();
    const w = watched(gitIn(app), () => ({ status: 1, stdout: '  nope \n', stderr: '' }));
    expect(() =>
      publishFiles(w.git, [['7/a.gif', gif]], {
        message: 'm',
        branch: 'pics',
        push: true,
        log: () => {},
      }),
    ).toThrow(/failed \(nope\);/);
  });

  const scratch = () => readdirSync(tmpdir()).filter((n) => n.startsWith('pr-gif-index-')).length;
  it.each([false, true])('leaves no scratch index behind (pushed: %s)', (push) => {
    const { app, gif } = repos();
    const before = scratch();
    publishFiles(gitIn(app), [['7/a.gif', gif]], { message: 'm', branch: 'pics', push, log: () => {} });
    expect(scratch()).toBe(before);
  });

  it('leaves no scratch index behind when the push fails', () => {
    const { app, gif } = repos();
    const before = scratch();
    expect(() =>
      publishFiles(watched(gitIn(app), () => ({ status: 1, stdout: '', stderr: 'x' })).git, [['7/a.gif', gif]], {
        message: 'm',
        branch: 'pics',
        push: true,
        log: () => {},
      }),
    ).toThrow();
    expect(scratch()).toBe(before);
  });
});

describe('withBlock, with markers torn or crossed', () => {
  it('takes a start whose end is a later start’s as no pair', () => {
    const body = `${S}\nRecorded automatically at \`abcdef1\`.\n${S}\n${E}`;
    expect(withBlock(body, 'a', 'NEW')).toBe(`${S}\nRecorded automatically at \`abcdef1\`.\n${S}\nNEW\n${E}`);
  });

  it('takes a start with no end after it as no pair', () => {
    expect(withBlock(`${S}\n`, 'a', 'NEW')).toBe(`${S}\n\n${S}\nNEW\n${E}\n`);
    expect(withBlock(`${S}\n${S}\n${E}`, 'a', 'NEW')).toBe(`${S}\n${S}\nNEW\n${E}`);
  });

  it('keeps text on the line after a dropped block of its own', () => {
    const auto = `${S}\nRecorded automatically at \`abc1234\`.\nold\n${E}`;
    const out = withBlock(`${auto} tail\n\nmore\n\n${S}\n${E}`, 'a', 'NEW');
    expect(out).toBe(` tail\n\nmore\n\n${S}\nNEW\n${E}`);
  });
});

describe('isAutomatic and staleNote', () => {
  it('reads only the first line of a block, not two joined', () => {
    const torn = `${S}Recorded automatically at \`abc12\n34567\`.${E}`;
    expect(isAutomatic(torn, 'a')).toBe(false);
  });

  it('marks a block whose first line follows its marker directly', () => {
    const block = `${S}Recorded automatically at \`abcdef1\`.${E}`;
    expect(staleNote(block, 'a', 'NOTE')).toBe(`${S}NOTE Recorded automatically at \`abcdef1\`.${E}`);
    expect(staleNote(`${S}x\nrest${E}`, 'a', 'NOTE')).toBe(`${S}NOTE x\nrest${E}`);
  });
});

describe('attachToPr', () => {
  const pair: Published = {
    name: 'sheet',
    before: 'pr-gif/sheet/sheet-before.gif',
    after: 'pr-gif/sheet/sheet-after.gif',
    sideBySide: null,
  };

  /** A gh keeping the description, `--attach`ed references becoming links. */
  function fakeGh(head: string) {
    let body = 'What changes.';
    const gh: Gh = (args) => {
      if (args[1] === 'view') {
        return { status: 0, stdout: JSON.stringify({ body, headRefOid: head }), stderr: '' };
      }
      let next = readFileSync(args[args.indexOf('--body-file') + 1], 'utf8');
      args.forEach((arg, i) => {
        if (args[i - 1] === '--attach') {
          next = next.replaceAll(`](${arg})`, `](https://github.com/user-attachments/assets/${i})`);
        }
      });
      body = next;
      return { status: 0, stdout: '', stderr: '' };
    };
    return { gh, body: () => body };
  }

  it('names the base the before was built from', () => {
    const fake = fakeGh('a'.repeat(40));
    const cwd = mkdtempSync(path.join(tmpdir(), 'pr-gif-attach-mutants-'));
    attachToPr({
      repo: 'o/r',
      pr: '4',
      cwd,
      scenarios: [pair],
      base: 'origin/dev',
      gh: fake.gh,
      log: () => {},
    });
    expect(fake.body()).toContain('| Scenario | Before (`origin/dev`) | After |');
  });

  it('says each side of a moved head in short, in the message it stops with', () => {
    const cwd = mkdtempSync(path.join(tmpdir(), 'pr-gif-attach-mutants-'));
    expect(() =>
      attachToPr({
        repo: 'o/r',
        pr: '4',
        cwd,
        scenarios: [pair],
        gh: fakeGh('b'.repeat(40)).gh,
        headSha: 'a'.repeat(40),
      }),
    ).toThrow(
      new RegExp(
        "^pr-gif: #4's head moved on to bbbbbbb from aaaaaaa, which these GIFs are for: that push's own run attaches its GIFs$",
      ),
    );
  });
});
