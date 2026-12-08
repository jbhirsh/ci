import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  ATTACH_LIMIT,
  ATTACH_MAX_BYTES,
  attachToDescription,
  attachmentLinksIn,
} from './attach.ts';
import type { Command } from './gh.ts';

describe('the limits', () => {
  it("are gh's 50 files an edit and GitHub's 10 MB a file", () => {
    expect(ATTACH_LIMIT).toBe(50);
    expect(ATTACH_MAX_BYTES).toBe(10 * 1024 * 1024);
  });
});

describe('attachmentLinksIn', () => {
  it('takes the attachment links, in order, and nothing else', () => {
    const a = 'https://github.com/user-attachments/assets/aaa-1';
    const b = 'https://github.com/user-attachments/assets/b_2';
    expect(
      attachmentLinksIn(`![x](${a}) https://github.com/o/r <img src="${b}" width="3"> ./local.png`),
    ).toEqual([a, b]);
    expect(attachmentLinksIn('')).toEqual([]);
  });
});

describe('attachToDescription', () => {
  /**
   * A fake gh over one PR's description, which `--attach` rewrites as gh's
   * manual says: each local reference to an attached file becomes its URL.
   */
  function fakeGh(body: string, opts: { keepLocal?: boolean; fail?: boolean } = {}) {
    const calls: string[][] = [];
    const gh: Command = (args) => {
      calls.push(args);
      if (opts.fail) throw new Error('gh pr failed: too large');
      let next = readFileSync(args[args.indexOf('--body-file') + 1], 'utf8');
      args.forEach((arg, i) => {
        if (args[i - 1] !== '--attach' || opts.keepLocal) return;
        next = next.replaceAll(`](${arg})`, `](https://github.com/user-attachments/assets/${i})`);
      });
      body = next;
      return { status: 0, stdout: '', stderr: '' };
    };
    return { gh, calls, view: () => body };
  }

  function attach(
    fake: ReturnType<typeof fakeGh>,
    files: readonly string[],
    was: string = fake.view(),
  ) {
    const cwd = mkdtempSync(path.join(tmpdir(), 'lib-attach-'));
    const logs: string[] = [];
    const body = `${was}\n${files.map((f) => `![${f}](./${f})`).join('\n')}`;
    const after = attachToDescription({
      repo: 'o/r',
      pr: '9',
      cwd,
      files,
      was,
      body,
      view: fake.view,
      gh: fake.gh,
      prefix: 'pictures',
      noun: 'picture',
      log: (l) => logs.push(l),
    });
    return { after, logs, cwd };
  }

  it('writes the body and attaches the files in one edit, then removes its body file', () => {
    const fake = fakeGh('Host.');
    const { after, logs, cwd } = attach(fake, ['a.png', 'b.png']);
    expect(fake.calls).toEqual([
      [
        'pr',
        'edit',
        '9',
        '--repo',
        'o/r',
        '--body-file',
        path.join(cwd, '.pictures-body-9.md'),
        '--attach',
        './a.png',
        '--attach',
        './b.png',
      ],
    ]);
    expect(after).toBe(
      'Host.\n![a.png](https://github.com/user-attachments/assets/8)\n![b.png](https://github.com/user-attachments/assets/10)',
    );
    expect(logs).toEqual(["pictures: attached 2 pictures to #9's description"]);
    expect(() => readFileSync(path.join(cwd, '.pictures-body-9.md'))).toThrow();
  });

  it("edits an issue's description with gh issue edit", () => {
    const fake = fakeGh('Issue.');
    const cwd = mkdtempSync(path.join(tmpdir(), 'lib-attach-'));
    attachToDescription({
      repo: 'o/r',
      pr: '9',
      kind: 'issue',
      cwd,
      files: ['a.png'],
      was: 'Issue.',
      body: 'Issue.\n![a](./a.png)',
      view: fake.view,
      gh: fake.gh,
      prefix: 'visual-review',
      noun: 'picture',
      log: () => {},
    });
    expect(fake.calls[0].slice(0, 3)).toEqual(['issue', 'edit', '9']);
  });

  it('attaches at most ATTACH_LIMIT an edit, reading the description again between', () => {
    const fake = fakeGh('');
    const files = Array.from({ length: ATTACH_LIMIT + 1 }, (_, i) => `p${i}.png`);
    const { after, logs } = attach(fake, files);
    expect(fake.calls.map((c) => c.filter((a) => a === '--attach').length)).toEqual([
      ATTACH_LIMIT,
      1,
    ]);
    expect(after).not.toContain('](./');
    expect(logs).toEqual([`pictures: attached ${ATTACH_LIMIT + 1} pictures to #9's description`]);
  });

  it('edits once with nothing to attach when the body changed, and not at all when not', () => {
    const fake = fakeGh('Old');
    const cwd = mkdtempSync(path.join(tmpdir(), 'lib-attach-'));
    const logs: string[] = [];
    const common = { repo: 'o/r', pr: '9', cwd, files: [], view: fake.view, gh: fake.gh };
    const options = {
      ...common,
      prefix: 'pictures',
      noun: 'picture',
      log: (l: string) => logs.push(l),
    };
    expect(attachToDescription({ ...options, was: 'Old', body: 'New' })).toBe('New');
    expect(fake.calls).toHaveLength(1);
    expect(fake.calls[0].includes('--attach')).toBe(false);
    expect(attachToDescription({ ...options, was: 'New', body: 'New' })).toBe('New');
    expect(fake.calls).toHaveLength(1);
    expect(logs).toEqual([
      "pictures: updated #9's description",
      "pictures: #9's description needs no change",
    ]);
  });

  it('attaches files even when the body it writes is the one it read', () => {
    const fake = fakeGh('Same');
    const cwd = mkdtempSync(path.join(tmpdir(), 'lib-attach-'));
    attachToDescription({
      repo: 'o/r',
      pr: '9',
      cwd,
      files: ['a.png'],
      was: 'Same',
      body: 'Same',
      view: fake.view,
      gh: fake.gh,
      prefix: 'pictures',
      noun: 'picture',
      log: () => {},
    });
    expect(fake.calls).toHaveLength(1);
    expect(fake.calls[0]).toContain('./a.png');
  });

  it('fails with the error that stopped it, not with one about its body file it never wrote', () => {
    const fake = fakeGh('Old');
    const cwd = path.join(mkdtempSync(path.join(tmpdir(), 'lib-attach-')), 'missing');
    expect(() =>
      attachToDescription({
        repo: 'o/r',
        pr: '9',
        cwd,
        files: [],
        was: 'Old',
        body: 'New',
        view: fake.view,
        gh: fake.gh,
        prefix: 'pictures',
        noun: 'picture',
        log: () => {},
      }),
    ).toThrow(/ENOENT.*open/);
    expect(fake.calls).toEqual([]);
  });

  it('checks for local references only in the span this run wrote, when given one', () => {
    // An earlier run's leftover, before ---, isn't this run's to fix: a gh
    // that rewrites only the reference after it.
    let body = 'Old block: ![x](./a.png)\n---';
    const gh: Command = (args) => {
      const next = readFileSync(args[args.indexOf('--body-file') + 1], 'utf8');
      const at = next.indexOf('---');
      body =
        next.slice(0, at) +
        next
          .slice(at)
          .replace('](./a.png)', `](${'https://github.com/user-attachments/assets/1'})`);
      return { status: 0, stdout: '', stderr: '' };
    };
    const was = body;
    const options = {
      repo: 'o/r',
      pr: '9',
      cwd: mkdtempSync(path.join(tmpdir(), 'lib-attach-')),
      files: ['a.png'],
      was,
      body: `${was}\n![a](./a.png)`,
      view: () => body,
      gh,
      prefix: 'pictures',
      noun: 'picture',
      log: () => {},
    };
    expect(() => attachToDescription(options)).toThrow('left a.png referenced locally');
    const after = attachToDescription({ ...options, span: (b) => b.slice(b.indexOf('---')) });
    expect(after).toBe(
      'Old block: ![x](./a.png)\n---\n![a](https://github.com/user-attachments/assets/1)',
    );
  });

  it('says one picture, not one pictures', () => {
    expect(attach(fakeGh(''), ['a.png']).logs).toEqual([
      "pictures: attached 1 picture to #9's description",
    ]);
  });

  it('fails when gh left a file referenced locally', () => {
    expect(() => attach(fakeGh('', { keepLocal: true }), ['a.png'])).toThrow(
      "pictures: gh uploaded the pictures but left a.png referenced locally in #9's description",
    );
  });

  it('says how far it got when an edit fails, keeping the cause', () => {
    let thrown: Error = new Error('none');
    try {
      attach(fakeGh('', { fail: true }), ['a.png', 'b.png']);
    } catch (error) {
      thrown = error as Error;
    }
    expect(thrown.message).toBe(
      'pictures: attaching to #9 stopped after 0 of 2 pictures; its description may still reference the rest locally (./…): run it again to attach them',
    );
    expect((thrown.cause as Error).message).toBe('gh pr failed: too large');
  });
});
