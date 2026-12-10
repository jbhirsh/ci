import { describe, expect, it } from 'vitest';
import {
  addedLines,
  applyChecked,
  lines,
  matchesGlob,
  patchPaths,
  patchProblems,
  refusedLinesIn,
  refusedPaths,
  stagedFiles,
} from './patch.ts';

const PATCH =
  'diff --git a/api/_instagram.ts b/api/_instagram.ts\n--- a/api/_instagram.ts\n+++ b/api/_instagram.ts\n@@ -1 +1 @@\n-a\n+b\n';
const RULES = { allowed: ['api/**'], refused: [], refusedLines: ['nosemgrep'] };

describe('patchPaths', () => {
  it('lists both sides of each file', () => {
    expect(patchPaths(PATCH)).toEqual(['api/_instagram.ts']);
    expect(patchPaths('diff --git a/x.ts b/y.ts\n')).toEqual(['x.ts', 'y.ts']);
    expect(patchPaths('')).toEqual([]);
  });
});

describe('matchesGlob', () => {
  it('reads * within a folder, ** across folders, ? as one character', () => {
    expect(matchesGlob('api/_instagram*.ts', 'api/_instagram.test.ts')).toBe(true);
    expect(matchesGlob('api/*.ts', 'api/x/y.ts')).toBe(false);
    expect(matchesGlob('api/**/*.ts', 'api/x/y.ts')).toBe(true);
    expect(matchesGlob('api/**/*.ts', 'api/y.ts')).toBe(true);
    expect(matchesGlob('src/**', 'src/a/b')).toBe(true);
    expect(matchesGlob('a?.ts', 'ab.ts')).toBe(true);
    expect(matchesGlob('a.ts', 'aXts')).toBe(false);
  });
});

describe('refusedPaths', () => {
  it('refuses .github/, .. and anything no glob allows', () => {
    const allowed = ['api/_instagram*.ts', '**'];
    expect(refusedPaths(['.github/workflows/x.yml', 'a/../b', 'api/x.ts'], allowed)).toEqual([
      '.github/workflows/x.yml',
      'a/../b',
    ]);
    expect(refusedPaths(['api/_instagram.ts', 'api/x.ts'], ['api/_instagram*.ts', ''])).toEqual([
      'api/x.ts',
    ]);
    expect(refusedPaths(['package.json', 'a/package-lock.json', 'x/.npmrc'], ['**'])).toEqual([
      'package.json',
      'a/package-lock.json',
      'x/.npmrc',
    ]);
    expect(refusedPaths(['src/a.ts', 'src/b.ts'], ['src/**'], ['src/b.ts', ''])).toEqual([
      'src/b.ts',
    ]);
  });
});

describe('stagedFiles', () => {
  it('lists each file, and the symlinks and submodules', () => {
    expect(
      stagedFiles(
        ':100644 100644 a b M\0x.ts\0:000000 120000 0 c A\0l\0:160000 160000 a b M\0sub\0',
      ),
    ).toEqual({ paths: ['x.ts', 'l', 'sub'], special: ['l', 'sub'] });
    expect(stagedFiles('')).toEqual({ paths: [], special: [] });
  });
});

describe('added lines', () => {
  it('reads the + lines, not the +++ header', () => {
    expect(addedLines(PATCH)).toEqual(['b']);
    expect(refusedLinesIn(`${PATCH}+x // NoSemgrep\n`, ['nosemgrep', 'eslint-disable'])).toEqual([
      'nosemgrep',
    ]);
    expect(lines(' a\n\n b \n')).toEqual(['a', 'b']);
    expect(lines(undefined)).toEqual([]);
  });
});

describe('patchProblems', () => {
  it('lists refused paths and lines, or no files', () => {
    expect(patchProblems(PATCH, RULES)).toEqual([]);
    expect(patchProblems(PATCH, { ...RULES, allowed: ['src/**'] })).toEqual([
      '`api/_instagram.ts`',
    ]);
    expect(patchProblems(`${PATCH}+// nosemgrep\n`, RULES)).toEqual(['a line holding `nosemgrep`']);
    expect(patchProblems('', RULES)).toEqual(['(no files)']);
  });
});

describe('applyChecked', () => {
  it('applies a patch whose staged files pass, and resets one whose files differ', () => {
    const ran: string[][] = [];
    const ok = applyChecked(
      (...args) => {
        ran.push(args);
        return args[0] === 'diff' ? ':100644 100644 a b M\0api/_instagram.ts\0' : '';
      },
      '/p/fix.patch',
      PATCH,
      RULES,
    );
    expect(ok).toEqual({ ok: true, paths: ['api/_instagram.ts'] });
    expect(ran[0]).toEqual(['apply', '--index', '--', '/p/fix.patch']);
    const bad: string[][] = [];
    expect(
      applyChecked(
        (...args) => {
          bad.push(args);
          return args[0] === 'diff'
            ? ':000000 120000 0 c A\0api/l\0:100644 100644 a b M\0.github/w\0'
            : '';
        },
        '/p/fix.patch',
        PATCH,
        RULES,
      ),
    ).toEqual({ ok: false, problems: ['`api/l`', '`.github/w`'] });
    expect(bad.at(-1)).toEqual(['reset', '--hard', 'HEAD']);
    expect(applyChecked(() => '', '/p', PATCH, RULES)).toEqual({
      ok: false,
      problems: ['(no files)'],
    });
  });
  it('never applies a patch its own text refuses', () => {
    const ran: string[][] = [];
    expect(applyChecked((...a) => (ran.push(a), ''), '/p', '', RULES)).toEqual({
      ok: false,
      problems: ['(no files)'],
    });
    expect(ran).toEqual([]);
  });
});
