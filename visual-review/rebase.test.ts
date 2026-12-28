import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { MAX_COMPARED, sameChange, sameFiles } from './rebase.ts';
import type { ComparedFile } from './rebase.ts';

const file = (over: Partial<ComparedFile> = {}): ComparedFile => ({
  filename: 'src/a.ts',
  status: 'modified',
  sha: 'a1',
  patch: '@@ -1,2 +1,3 @@ function a() {\n one\n+two\n three',
  ...over,
});

describe('sameFiles', () => {
  it('takes the same patch at another place in a file main also changed', () => {
    const moved = file({ sha: 'b2', patch: '@@ -41,2 +41,3 @@\n one\n+two\n three' });
    expect(sameFiles([file()], [moved])).toBe(true);
  });

  it('takes files in any order, and one ending up as the same blob without a patch', () => {
    const png = file({ filename: 'a.png', patch: undefined, sha: 'c3' });
    expect(sameFiles([file(), png], [png, file()])).toBe(true);
  });

  it.each([
    ['another line', { sha: 'b2', patch: '@@ -1,2 +1,3 @@\n one\n+TWO\n three' }],
    ['another context line', { sha: 'b2', patch: '@@ -1,2 +1,3 @@\n ONE\n+two\n three' }],
    ['a changed line that looks like a hunk header', { sha: 'b2', patch: '@@ -1,2 +1,3 @@\n one\n+@@ x @@\n three' }],
    ['another blob with no patch to read', { sha: 'b2', patch: undefined }],
    ['the same blob, its patch no longer readable', { patch: undefined }],
    ['another status', { status: 'added' }],
    ['another old name', { previous_filename: 'src/old.ts' }],
    ['another file', { filename: 'src/b.ts' }],
  ])('refuses %s', (_, over) => {
    expect(sameFiles([file()], [file(over)])).toBe(false);
    expect(sameFiles([file(over)], [file()])).toBe(false);
  });

  it.each(['\r', '\u2028', '\u2029'])('refuses code hidden after %j and a hunk mark', (end) => {
    const hidden = (code: string) => file({ sha: code, patch: `@@ -1 +1 @@\n+/*${end}@@ */ ${code}() /* */` });
    expect(sameFiles([hidden('good')], [hidden('good')])).toBe(true);
    expect(sameFiles([hidden('good')], [hidden('evil')])).toBe(false);
  });

  it('refuses one blob reached by another patch, as main now holds part of the change', () => {
    expect(sameFiles([file()], [file({ patch: '@@ -1,2 +1,3 @@\n one\n+two' })])).toBe(false);
  });

  it('refuses another blob when neither has a patch', () => {
    const png = file({ patch: undefined });
    expect(sameFiles([png], [{ ...png, sha: 'b2' }])).toBe(false);
  });

  it('refuses two files when only one is the same', () => {
    const [b, other] = [file({ filename: 'b' }), file({ filename: 'b', patch: '@@ -1 +1 @@\n+x' })];
    expect(sameFiles([file(), b], [file(), other])).toBe(false);
  });

  it('refuses blobs GitHub names neither of, with no patch', () => {
    const none = file({ sha: null, patch: undefined });
    expect(sameFiles([none], [none])).toBe(false);
  });

  it('refuses a file more or less, no files, and a list that may be cut', () => {
    expect(sameFiles([file()], [file(), file({ filename: 'b' })])).toBe(false);
    expect(sameFiles([file(), file({ filename: 'b' })], [file()])).toBe(false);
    expect(sameFiles([], [])).toBe(false);
    const many = (n: number) => Array.from({ length: n }, (_, i) => file({ filename: `f${i}` }));
    expect(sameFiles(many(MAX_COMPARED - 1), many(MAX_COMPARED - 1))).toBe(true);
    expect(sameFiles(many(MAX_COMPARED), many(MAX_COMPARED))).toBe(false);
  });

  it('ignores where hunks sit and nothing else, for any lines', async () => {
    const line = fc.tuple(fc.constantFrom(' ', '+', '-'), fc.string()).map(([mark, text]) => mark + text);
    const lines = fc.array(line, { minLength: 1, maxLength: 5 });
    const at = (n: number, body: string[]) =>
      file({ sha: `s${n}`, patch: [`@@ -${n} +${n} @@ f`, ...body].join('\n') });
    await fc.assert(
      fc.property(lines, lines, (a, b) => {
        expect(sameFiles([at(1, a)], [at(2, a)])).toBe(true);
        expect(sameFiles([at(1, a)], [at(2, b)])).toBe(a.join('\n') === b.join('\n'));
      }),
    );
  });
});

describe('sameChange', () => {
  const api = (answers: Record<string, unknown>) => (_: string, route: string) => answers[route];

  it('reads each head against the base', () => {
    const answers = {
      'repos/o/r/compare/base...was': { files: [file()] },
      'repos/o/r/compare/base...now': { files: [file()] },
    };
    expect(sameChange(api(answers), 'o/r', 'base', 'was', 'now')).toBe(true);
  });

  it("isn't sure of an answer with no files", () => {
    const answers = { 'repos/o/r/compare/base...was': {}, 'repos/o/r/compare/base...now': {} };
    expect(sameChange(api(answers), 'o/r', 'base', 'was', 'now')).toBe(false);
  });
});
