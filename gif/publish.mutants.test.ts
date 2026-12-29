// publish.ts edges publish.test.ts leaves: odd markers, remotes and notes.
// Git options and the retry limit: publish.mutants.integration.test.ts.

import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Gh, Published } from './publish.ts';

// Loaded afresh for each test, or Stryker would miss changes to its constants.
let attachToPr: (typeof import('./publish.ts'))['attachToPr'];
let isAutomatic: (typeof import('./publish.ts'))['isAutomatic'];
let markdownTable: (typeof import('./publish.ts'))['markdownTable'];
let repoFromRemote: (typeof import('./publish.ts'))['repoFromRemote'];
let sizeNote: (typeof import('./publish.ts'))['sizeNote'];
let staleNote: (typeof import('./publish.ts'))['staleNote'];
let withBlock: (typeof import('./publish.ts'))['withBlock'];
beforeEach(async () => {
  vi.resetModules();
  ({ attachToPr, isAutomatic, markdownTable, repoFromRemote, sizeNote, staleNote, withBlock } =
    await import('./publish.ts'));
});

const S = '<!-- pr-gif:a -->';
const E = '<!-- /pr-gif:a -->';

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

describe('withBlock, with markers torn or crossed', () => {
  it('takes a start whose end is a later start’s as no pair', () => {
    const body = `${S}\nRecorded automatically at \`abcdef1\`.\n${S}\n${E}`;
    expect(withBlock(body, 'a', 'NEW')).toBe(`${S}\nRecorded automatically at \`abcdef1\`.\n${S}\nNEW\n${E}`);
  });

  it('takes a start with no end after it as no pair', () => {
    expect(withBlock(`${S}\n`, 'a', 'NEW')).toBe(`${S}\n\n${S}\nNEW\n${E}\n`);
    expect(withBlock(`${S}\n${S}\n${E}`, 'a', 'NEW')).toBe(`${S}\n${S}\nNEW\n${E}`);
  });

  it('writes the block once when removing an automatic one would pair the stray markers round it', () => {
    const auto = `${S}\nRecorded automatically at \`abcdef1\`.\n${E}`;
    const once = withBlock(`${S}\n${E}\n${S}\n${auto}\n${E}`, 'a', 'NEW');
    expect(once.split('NEW')).toHaveLength(2);
    expect(withBlock(once, 'a', 'NEW')).toBe(once);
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
