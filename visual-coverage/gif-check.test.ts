import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { addedLines, checkPr, markersOf, removedLines, waiverOf } from './gif-check.ts';

describe('removedLines', () => {
  it('takes the removed lines of a patch, never its headers or additions', () => {
    expect(removedLines('@@ -1,2 +1 @@\n--- x\n-old\n+new\n context\n-animate-spin')).toEqual([
      'old',
      'animate-spin',
    ]);
  });
});

describe('addedLines', () => {
  it('takes the added lines of a patch, never its headers or removals', () => {
    expect(addedLines('@@ -1 +1,2 @@\n-old\n+new\n context\n+++ x\n+animate-spin')).toEqual([
      'new',
      'animate-spin',
    ]);
  });
});

describe('markersOf', () => {
  it('lists each scenario once', () => {
    expect(
      markersOf(
        '<!-- pr-gif:add-sheet --><!-- /pr-gif:add-sheet -->\n<!--pr-gif:add-sheet-->\n<!-- pr-gif:a.b_c -->',
      ),
    ).toEqual(['add-sheet', 'a.b_c']);
  });
});

describe('waiverOf', () => {
  it('reads the box, its state and its reason', () => {
    expect(waiverOf('nothing')).toEqual({ state: 'absent' });
    expect(waiverOf('- [ ] **You:** No GIF needed: a colour')).toEqual({
      state: 'open',
      reason: 'a colour',
    });
    expect(waiverOf('- [x] **You:** No GIF needed: a colour only')).toEqual({
      state: 'ticked',
      reason: 'a colour only',
    });
    expect(waiverOf('- [x] No GIF needed')).toEqual({ state: 'ticked', reason: '' });
  });

  it('does not count a box in a comment or a code fence', () => {
    expect(waiverOf('<!-- - [x] **You:** No GIF needed: x -->')).toEqual({ state: 'absent' });
    expect(waiverOf('```\n- [x] No GIF needed: x\n```')).toEqual({ state: 'absent' });
  });
});

describe('checkPr', () => {
  const root = mkdtempSync(path.join(tmpdir(), 'gifchk-'));
  mkdirSync(path.join(root, '.github'));
  writeFileSync(
    path.join(root, '.github/ci.json'),
    JSON.stringify({ gif: { scenarios: 'scripts/gif-scenarios' } }),
  );
  const files = (list: object[]) => list.map((f) => JSON.stringify(f)).join('\n');
  const api = (list: object[], body: string) => (args: string[]) =>
    args.some((a) => a.includes('/files')) ? files(list) : JSON.stringify({ body });

  it('needs a scenario and its marker for motion in src', () => {
    const v = checkPr(
      'o/r',
      1,
      api(
        [
          {
            filename: 'src/Sheet.tsx',
            status: 'modified',
            patch: '+<div className="transition-transform">',
          },
        ],
        '',
      ),
      root,
    );
    expect(v.needs).toEqual(['motion added in src/Sheet.tsx']);
    expect(v.missing[0]).toBe('the PR adds or changes no GIF scenario');
  });

  it('does not count motion a file only moved', () => {
    const v = checkPr(
      'o/r',
      1,
      api(
        [
          {
            filename: 'src/Sheet.tsx',
            status: 'modified',
            patch:
              '-<div className="p-4 transition-transform">\n+<div className="transition-transform p-4">',
          },
        ],
        '',
      ),
      root,
    );
    expect(v).toEqual({ needs: [], missing: [] });
  });

  it('is met by a scenario with its marker', () => {
    const list = [
      { filename: 'src/Sheet.tsx', status: 'modified', patch: '+animate-spin' },
      { filename: 'scripts/gif-scenarios/sheet.ts', status: 'added', patch: '+x' },
    ];
    expect(
      checkPr('o/r', 1, api(list, '<!-- pr-gif:sheet --><!-- /pr-gif:sheet -->'), root).missing,
    ).toEqual([]);
  });
});

describe('markersOf and waiverOf, the edges', () => {
  it('reads a marker with no space, and not one that runs on', () => {
    expect(markersOf('<!--pr-gif:a-->')).toEqual(['a']);
    expect(markersOf('<!-- pr-gif:a -->')).toEqual(['a']);
    expect(markersOf('<!-- pr-gif:a b -->')).toEqual([]);
    expect(markersOf('<!-- pr-gif:a\n -->')).toEqual(['a']);
  });

  it('strips the marks around a reason, and keeps the rest', () => {
    expect(waiverOf('- [ ] **You:** No GIF needed: **a** _colour_ <b>')).toEqual({
      state: 'open',
      reason: 'a colour b',
    });
    expect(waiverOf('- [ ] No GIF needed:   spaced   ')).toEqual({
      state: 'open',
      reason: 'spaced',
    });
  });
});

describe('checkPr, the files and the config', () => {
  const dirWith = (ci: object | null) => {
    const root = mkdtempSync(path.join(tmpdir(), 'gifchk2-'));
    mkdirSync(path.join(root, '.github'));
    writeFileSync(path.join(root, '.github/ci.json'), JSON.stringify(ci ?? {}));
    return root;
  };
  const run = (root: string, list: object[]) =>
    checkPr(
      'o/r',
      1,
      (args) =>
        args.some((a) => a.includes('/files'))
          ? list.map((f) => JSON.stringify(f)).join('\n')
          : JSON.stringify({ body: '<!-- pr-gif:s -->' }),
      root,
    );
  const motion = { filename: 'src/A.tsx', status: 'modified', patch: '+animate-spin' };

  it('reads a scenario only in the configured folder, in the configured source', () => {
    const web = dirWith({ gif: { scenarios: 'gifs' } });
    expect(
      run(web, [motion, { filename: 'gifs/s.ts', status: 'added', patch: '+x' }]).missing,
    ).toEqual([]);
    expect(run(web, [motion]).missing[0]).toBe('the PR adds or changes no GIF scenario');
    const videos = dirWith({ gif: { scenarios: 'flows', source: 'ci-videos' } });
    expect(
      run(videos, [motion, { filename: 'flows/s.yaml', status: 'added', patch: '+x' }]).missing,
    ).toEqual([]);
    expect(
      run(videos, [motion, { filename: 'flows/s.ts', status: 'added', patch: '+x' }]).missing[0],
    ).toBe('the PR adds or changes no GIF scenario');
  });

  it('has no scenario at all without the setting', () => {
    expect(run(dirWith({}), [motion]).missing[0]).toBe('the PR adds or changes no GIF scenario');
  });

  it('reads a file only with a name and a patch', () => {
    const root = dirWith({});
    expect(run(root, [{ filename: 'src/A.tsx', status: 'modified' }]).needs).toEqual([]);
    expect(run(root, [{ status: 'modified', patch: '+animate-spin' }]).needs).toEqual([]);
    expect(run(root, [{ filename: 'src/A.tsx', patch: '+animate-spin' }]).needs).toEqual([
      'motion added in src/A.tsx',
    ]);
    expect(run(root, [{ filename: 5, patch: '+animate-spin' }]).needs).toEqual([]);
    expect(run(root, [{ filename: 'src/A.tsx', patch: 5 }]).needs).toEqual([]);
  });
});
