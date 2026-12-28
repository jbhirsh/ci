import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { addedLines, checkPr, markersOf, openedBy, removedLines, waiverOf } from './gif-check.ts';
import { typescriptFor } from '../comment-only/git.ts';

// Loads TypeScript, so no one test waits for it.
typescriptFor();

describe('removedLines', () => {
  it('takes the removed lines of a patch, never its additions, and keeps a removed `--x` line', () => {
    expect(removedLines('@@ -1,2 +1 @@\n---x: 1\n-old\n+new\n context\n-animate-spin')).toEqual([
      '--x: 1',
      'old',
      'animate-spin',
    ]);
  });
});

describe('addedLines', () => {
  it('takes the added lines of a patch, never its removals, and keeps an added `++x` line', () => {
    expect(addedLines('@@ -1 +1,2 @@\n-old\n+new\n context\n+++x\n+animate-spin')).toEqual([
      'new',
      '++x',
      'animate-spin',
    ]);
  });
});

describe('markersOf', () => {
  it('lists each scenario once', () => {
    expect(
      markersOf('<!-- pr-gif:add-sheet --><!-- /pr-gif:add-sheet -->\n<!--pr-gif:add-sheet-->\n<!-- pr-gif:a.b_c -->'),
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
  writeFileSync(path.join(root, '.github/ci.json'), JSON.stringify({ gif: { scenarios: 'scripts/gif-scenarios' } }));
  const files = (list: object[]) => list.map((f) => JSON.stringify(f)).join('\n');
  const api =
    (list: object[], body: string, sources: Record<string, string> = {}) =>
    (args: string[]) =>
      args.some((a) => a.includes('/files'))
        ? files(list)
        : args.some((a) => a.includes('/contents/'))
          ? (sources[
              args
                .find((a) => a.includes('/contents/'))!
                .split('/contents/')[1]
                .split('?')[0]
            ] ?? '')
          : JSON.stringify({ body, head: { sha: 'abc123' } });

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
            patch: '-<div className="p-4 transition-transform">\n+<div className="transition-transform p-4">',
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
    expect(checkPr('o/r', 1, api(list, '<!-- pr-gif:sheet --><!-- /pr-gif:sheet -->'), root).missing).toEqual([]);
  });
});

describe('markersOf and waiverOf, the edges', () => {
  it('reads a marker with no space, and not one that runs on', () => {
    expect(markersOf('<!--pr-gif:a-->')).toEqual(['a']);
    expect(markersOf('<!-- pr-gif:a -->')).toEqual(['a']);
    expect(markersOf('<!-- pr-gif:a b -->')).toEqual([]);
    expect(markersOf('<!-- pr-gif:a\n -->')).toEqual(['a']);
  });

  it('takes `You:` and the reason with no space after either', () => {
    expect(waiverOf('- [ ] You:No GIF needed:x')).toEqual({ state: 'open', reason: 'x' });
    expect(waiverOf('- [ ] You:  No GIF needed: x')).toEqual({ state: 'open', reason: 'x' });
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
    expect(run(web, [motion, { filename: 'gifs/s.ts', status: 'added', patch: '+x' }]).missing).toEqual([]);
    expect(run(web, [motion]).missing[0]).toBe('the PR adds or changes no GIF scenario');
    const videos = dirWith({ gif: { scenarios: 'flows', source: 'ci-videos' } });
    expect(run(videos, [motion, { filename: 'flows/s.yaml', status: 'added', patch: '+x' }]).missing).toEqual([]);
    expect(run(videos, [motion, { filename: 'flows/s.ts', status: 'added', patch: '+x' }]).missing[0]).toBe(
      'the PR adds or changes no GIF scenario',
    );
  });

  it('has no scenario at all without the setting', () => {
    expect(run(dirWith({}), [motion]).missing[0]).toBe('the PR adds or changes no GIF scenario');
  });

  it('reads a file only with a name and a patch', () => {
    const root = dirWith({});
    expect(run(root, [{ filename: 'src/A.tsx', status: 'modified' }]).needs).toEqual([]);
    expect(run(root, [{ status: 'modified', patch: '+animate-spin' }]).needs).toEqual([]);
    expect(run(root, [{ filename: 'src/A.tsx', patch: '+animate-spin' }]).needs).toEqual(['motion added in src/A.tsx']);
    expect(run(root, [{ filename: 5, patch: '+animate-spin' }]).needs).toEqual([]);
    expect(run(root, [{ filename: 'src/A.tsx', patch: 5 }]).needs).toEqual([]);
  });
});

describe('openedBy', () => {
  const key = '/rules/:slug › dialog:Kingdom cards';
  it('says a scenario opens a key when its source names the dialog and the route', () => {
    const src = "await page.goto('/rules/dominion'); await page.getByRole('dialog', { name: 'Kingdom cards' });";
    expect(openedBy({ a: src }, [key])).toEqual({ a: [key] });
  });
  it('does not when the dialog is never named, or the route is not', () => {
    expect(openedBy({ a: "goto('/rules/dominion')" }, [key])).toEqual({ a: [] });
    expect(openedBy({ a: "name: 'Kingdom cards'; goto('/other')" }, [key])).toEqual({ a: [] });
  });
  it('reads a bare route by its static start, and the home page as /', () => {
    expect(openedBy({ a: 'goto(`/poll/x`)' }, ['/poll/:id'])).toEqual({ a: ['/poll/:id'] });
    expect(openedBy({ a: "goto('/')" }, ['/'])).toEqual({ a: ['/'] });
    expect(openedBy({ a: 'nothing' }, ['/'])).toEqual({ a: [] });
  });
  it("reads past the owner's mark to the pop-up, or the route", () => {
    const src = "goto('/rules/dominion'); getByRole('dialog', { name: 'Kingdom cards' })";
    expect(openedBy({ a: src }, [`${key} › as:owner`])).toEqual({ a: [`${key} › as:owner`] });
    expect(openedBy({ a: "goto('/plays')" }, ['/plays › as:owner'])).toEqual({ a: ['/plays › as:owner'] });
  });
  it('takes the innermost pop-up name of a nested key', () => {
    const k = '/g › dialog:A › menu:View';
    expect(openedBy({ a: "'/g' 'View'" }, [k])).toEqual({ a: [k] });
    expect(openedBy({ a: "'/g' 'A'" }, [k])).toEqual({ a: [] });
  });
});

describe('checkPr with new keys', () => {
  const root = mkdtempSync(path.join(tmpdir(), 'gifchk3-'));
  mkdirSync(path.join(root, '.github'));
  writeFileSync(path.join(root, '.github/ci.json'), JSON.stringify({ gif: { scenarios: 'scripts/gif-scenarios' } }));
  const list = [{ filename: 'scripts/gif-scenarios/kingdom.ts', status: 'added', patch: '+x' }];
  const make = (source: string) => (args: string[]) =>
    args.some((a) => a.includes('/files'))
      ? list.map((f) => JSON.stringify(f)).join('\n')
      : args.some((a) => a.includes('scripts/gif-scenarios/kingdom.ts?ref=abc123'))
        ? source
        : JSON.stringify({ body: '<!-- pr-gif:kingdom -->', head: { sha: 'abc123' } });
  const key = '/rules/:slug › dialog:Kingdom cards';
  it('is met when the scenario names the key', () => {
    expect(checkPr('o/r', 1, make("goto('/rules/x'); name: 'Kingdom cards'"), root, [key])).toEqual({
      needs: [`new: ${key}`],
      missing: [],
    });
  });
  it('says which key no scenario opens', () => {
    expect(checkPr('o/r', 1, make("goto('/rules/x')"), root, [key]).missing).toEqual([
      `no GIF scenario opens ${key}`,
      'or the owner ticks "No GIF needed", which visual review adds to the Checklist',
    ]);
  });
});

describe('checkPr, lines that are not files', () => {
  const root = mkdtempSync(path.join(tmpdir(), 'gifchk4-'));
  mkdirSync(path.join(root, '.github'));
  writeFileSync(path.join(root, '.github/ci.json'), JSON.stringify({ gif: { scenarios: 'scripts/gif-scenarios' } }));
  const run = (lines: string[]) =>
    checkPr(
      'o/r',
      1,
      (args) =>
        args.some((a) => a.includes('/files')) ? lines.join('\n') : JSON.stringify({ body: '', head: { sha: 'abc' } }),
      root,
    );

  it('passes over text that is not JSON, and objects with no file name', () => {
    expect(
      run([
        'not json',
        '{"status":"modified"}',
        'null',
        '{"filename":"src/A.tsx","status":"modified","patch":"+animate-spin"}',
      ]).needs,
    ).toEqual(['motion added in src/A.tsx']);
  });

  it('does not count a removed scenario as one the PR adds', () => {
    const v = run([
      '{"filename":"src/A.tsx","status":"modified","patch":"+animate-spin"}',
      '{"filename":"scripts/gif-scenarios/a.ts","status":"removed","patch":"-x"}',
    ]);
    expect(v.missing[0]).toBe('the PR adds or changes no GIF scenario');
  });
});

describe('a scenario whose change is comments alone', () => {
  it('is no changed scenario, as PR GIFs records none', () => {
    const root = mkdtempSync(path.join(tmpdir(), 'gifchk-comments-'));
    mkdirSync(path.join(root, '.github'));
    writeFileSync(path.join(root, '.github/ci.json'), JSON.stringify({ gif: { scenarios: 'gifs' } }));
    const listed = [
      { filename: 'src/A.tsx', status: 'modified', patch: '+animate-spin' },
      { filename: 'gifs/s.ts', status: 'modified', patch: '-// long\n+// short' },
    ];
    const api = (after: string) => (args: string[]) => {
      if (args.some((a) => a.includes('/files'))) return listed.map((f) => JSON.stringify(f)).join('\n');
      const file = args.find((a) => a.includes('/contents/'));
      if (file) return file.endsWith('base') ? '// long\nexport const a = 1;\n' : after;
      return JSON.stringify({ body: '<!-- pr-gif:s -->', head: { sha: 'head' }, base: { sha: 'base' } });
    };
    const run = (after: string) => checkPr('o/r', 1, api(after), root).missing;
    expect(run('// short\nexport const a = 1;\n')[0]).toBe('the PR adds or changes no GIF scenario');
    expect(run('// short\nexport const a = 2;\n')).toEqual([]);
  });
});
