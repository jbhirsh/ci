// The edges of publish.ts that publish.test.ts leaves open: the options each git
// call is given, the retry limit, and how torn or odd markers read.

import { execFileSync } from 'node:child_process';
import { mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  attachToPr,
  gitIn,
  isAutomatic,
  markdownTable,
  publishFiles,
  repoFromRemote,
  sizeNote,
  staleNote,
  withBlock,
} from './publish.ts';
import type { Gh, Git, Published } from './publish.ts';

const S = '<!-- pr-gif:a -->';
const E = '<!-- /pr-gif:a -->';

function repos() {
  const dir = mkdtempSync(path.join(tmpdir(), 'gif-publish-mutants-'));
  const origin = path.join(dir, 'origin.git');
  const app = path.join(dir, 'app');
  const env = Object.fromEntries(
    Object.entries(process.env).filter(([k]) => !k.startsWith('GIT_')),
  );
  const raw = (...args: string[]) => execFileSync('git', args, { encoding: 'utf8', env }).trim();
  raw('init', '-q', '--bare', origin);
  raw('init', '-q', app);
  for (const [k, v] of [
    ['user.name', 'Test'],
    ['user.email', 'test@example.com'],
    ['commit.gpgsign', 'false'],
  ]) {
    raw('-C', app, 'config', k, v);
  }
  raw('-C', app, 'remote', 'add', 'origin', origin);
  const gif = path.join(dir, 'a.gif');
  writeFileSync(gif, 'GIF89a');
  return { dir, origin, app, gif, raw };
}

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

  it('gives up at once on a branch that has not moved, new or not', () => {
    const { app, gif } = repos();
    const real = gitIn(app);
    const refusing = (n: number): ReturnType<Git> => ({ status: 1, stdout: '', stderr: `no ${n}` });
    const fresh = watched(real, refusing);
    expect(() =>
      publishFiles(fresh.git, [['7/a.gif', gif]], {
        message: 'm',
        branch: 'pics',
        push: true,
        log: () => {},
      }),
    ).toThrow(/failed \(no 1\)/);
    expect(fresh.pushes()).toBe(1);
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
    const { app, gif } = repos();
    const real = gitIn(app);
    let moves = 0;
    const w = watched(real, (n) => {
      moves += 1;
      publishFiles(real, [[`x/${n}.gif`, gif]], {
        message: `m${n}`,
        branch: 'pics',
        push: true,
        log: () => {},
      });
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
    ).toThrow(
      new RegExp(
        `failed \\(X{400}\\); push it with: git push origin [0-9a-f]{40}:refs/heads/pics$`,
      ),
    );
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

  it('leaves no scratch index behind, pushed or not', () => {
    const { app, gif } = repos();
    const scratch = () => readdirSync(tmpdir()).filter((n) => n.startsWith('pr-gif-index-'));
    const before = scratch().length;
    for (const push of [false, true]) {
      publishFiles(gitIn(app), [['7/a.gif', gif]], {
        message: 'm',
        branch: 'pics',
        push,
        log: () => {},
      });
    }
    expect(() =>
      publishFiles(
        watched(gitIn(app), () => ({ status: 1, stdout: '', stderr: 'x' })).git,
        [['7/a.gif', gif]],
        {
          message: 'm',
          branch: 'pics',
          push: true,
          log: () => {},
        },
      ),
    ).toThrow();
    expect(scratch().length).toBe(before);
  });
});

describe('withBlock, with markers torn or crossed', () => {
  it('takes a start whose end is a later start’s as no pair', () => {
    const body = `${S}\nRecorded automatically at \`abcdef1\`.\n${S}\n${E}`;
    expect(withBlock(body, 'a', 'NEW')).toBe(
      `${S}\nRecorded automatically at \`abcdef1\`.\n${S}\nNEW\n${E}`,
    );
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
    expect(staleNote(block, 'a', 'NOTE')).toBe(
      `${S}NOTE Recorded automatically at \`abcdef1\`.${E}`,
    );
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
