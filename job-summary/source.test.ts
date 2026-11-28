import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  SNIPPET_LINES,
  changedFiles,
  failureLine,
  realGit,
  locate,
  snippet,
  testLine,
  testPath,
  trackedFiles,
} from './source.ts';
import type { TestCase } from './junit.ts';

const FILES = [
  'job-summary/render.test.ts',
  'e2e/home.spec.ts',
  'e2e/phone/home.spec.ts',
  '.maestro/19_swipe.yaml',
];

describe('realGit', () => {
  // In git's own words, whatever the machine's language.
  beforeEach(() => {
    vi.stubEnv('LC_ALL', 'C');
  });
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("gives git's output as text, however long, and throws with git's error", () => {
    // Usage runs to a few kilobytes: more than a small buffer holds.
    const usage = realGit(['--help']);
    expect(typeof usage).toBe('string');
    expect(usage.length).toBeGreaterThan(1024);
    expect(usage).toMatch(/^usage: git /);
    expect(() => realGit(['no-such-command'])).toThrow(/not a git command/);
  });
});

describe('trackedFiles', () => {
  it("lists git's files, or none outside a checkout", () => {
    expect(trackedFiles(() => 'a.mjs\nb/c.mjs\n')).toEqual(['a.mjs', 'b/c.mjs']);
    expect(
      trackedFiles(() => {
        throw new Error('not a git repository');
      }),
    ).toEqual([]);
  });
});

describe('testPath', () => {
  it("finds a test's file from its file attribute or suite, exactly or by its ending", () => {
    expect(testPath({ source: './.maestro/19_swipe.yaml', suite: 'Swipe' }, FILES)).toBe(
      '.maestro/19_swipe.yaml',
    );
    expect(testPath({ source: '', suite: 'job-summary/render.test.ts' }, FILES)).toBe(
      'job-summary/render.test.ts',
    );
    expect(testPath({ source: '', suite: 'phone/home.spec.ts' }, FILES)).toBe(
      'e2e/phone/home.spec.ts',
    );
  });

  it('gives nothing for a name that matches no file, or more than one', () => {
    expect(testPath({ source: '', suite: 'home.spec.ts' }, FILES)).toBe('');
    expect(testPath({ source: '', suite: 'gone.test.mjs' }, FILES)).toBe('');
    expect(testPath({ source: '', suite: '' }, FILES)).toBe('');
    // Only a leading ./ goes: one further in is part of the name.
    expect(testPath({ source: '', suite: 'e2e/./home.spec.ts' }, FILES)).toBe('');
  });
});

describe('testLine', () => {
  it("finds the title as a string in any quotes, or the file's first line", () => {
    const lines = [
      "describe('x', () => {",
      '  it("reads it", () => {',
      '  test(`keeps it`, () => {});',
      "    expect(name).toBe('');",
    ];
    expect(testLine(lines, 'reads it')).toBe(2);
    expect(testLine(lines, 'keeps it')).toBe(3);
    expect(testLine(lines, 'not here')).toBe(1);
    expect(testLine(lines, '')).toBe(1);
  });
});

describe('failureLine', () => {
  it("reads the line a failure's stack points at in the test's file", () => {
    expect(
      failureLine(
        'AssertionError\n ❯ job-summary/render.test.ts:142:18',
        'job-summary/render.test.ts',
      ),
    ).toBe(142);
    expect(failureLine('at Object.<anonymous> (a.b.test.mjs:9:1)', 'x/a.b.test.mjs')).toBe(9);
    expect(failureLine('at other.test.mjs:3:1', 'x/render.test.mjs')).toBe(0);
    expect(failureLine('anything', '')).toBe(0);
    expect(failureLine('at x.test.mjs:3:1', '')).toBe(0);
  });
});

describe('snippet', () => {
  const lines = [
    "describe('a', () => {",
    "  it('one', () => {",
    '    const x = 1;',
    '    expect(x).toBe(2);',
    '  });',
    "  it('two', () => {});",
    '});',
  ];

  it('takes a test from its first line to the line that closes it, marking the failure', () => {
    expect(snippet(lines, 2, 4)).toEqual([
      [2, "  it('one', () => {", false],
      [3, '    const x = 1;', false],
      [4, '    expect(x).toBe(2);', true],
      [5, '  });', false],
    ]);
  });

  it('starts near the failure when it is far from the first line, and stops at the cap', () => {
    const long = Array.from({ length: 60 }, (_, i) => `    line ${i + 1}`);
    const cut = snippet(long, 1, 40);
    expect(cut[0][0]).toBe(32);
    expect(cut).toHaveLength(SNIPPET_LINES);
    expect(cut.find((l) => l[2])?.[0]).toBe(40);
  });

  it('marks a failure on the closing line, and goes past a close to a failure after it', () => {
    expect(snippet(lines, 2, 5).map(([n, , hit]) => [n, hit])).toEqual([
      [2, false],
      [3, false],
      [4, false],
      [5, true],
    ]);
    // The failure is in the next test: on to the close after it.
    expect(snippet(lines, 2, 6).map(([n, , hit]) => [n, hit])).toEqual([
      [2, false],
      [3, false],
      [4, false],
      [5, false],
      [6, true],
      [7, false],
    ]);
  });

  it('closes only at a bracket starting a line back at the first line’s indent', () => {
    const nested = [
      "describe('a', () => {",
      "  it('one', () => {",
      '    if (x) {',
      '      y();',
      '    }',
      'expect(z).toBe(1);',
      '  });',
      '  const after = 1;',
    ];
    expect(snippet(nested, 2, 0).map(([n]) => n)).toEqual([2, 3, 4, 5, 6, 7]);
    // A test's first line never closes it, even when it starts with one.
    expect(snippet(['});', 'x', '});', 'y'], 1, 0).map(([n]) => n)).toEqual([1, 2, 3]);
  });

  it('starts near a failure before the first line, or at the first line itself', () => {
    const long = Array.from({ length: 60 }, (_, i) => `    line ${i + 1}`);
    expect(snippet(long, 20, 12)[0][0]).toBe(4);
    expect(snippet(long, 20, 20)[0][0]).toBe(20);
    // The last line of the first line's window keeps it; the one after moves it.
    expect(snippet(long, 1, 16)[0][0]).toBe(1);
    expect(snippet(long, 1, 17)[0][0]).toBe(9);
  });

  it('runs to the end of a file that ends before the test closes', () => {
    expect(snippet(['a', 'b'], 1, 0)).toEqual([
      [1, 'a', false],
      [2, 'b', false],
    ]);
  });

  it('is empty for a file it could not read', () => {
    expect(snippet([], 1, 0)).toEqual([]);
  });
});

describe('locate', () => {
  const files: Record<string, string> = {
    'job-summary/render.test.ts':
      "describe('r', () => {\n  it('draws', () => {\n    expect(1).toBe(2);\n  });\n});",
    '.maestro/19_swipe.yaml': 'appId: x\n---\n- launchApp',
  };
  const tc = (
    t: Partial<TestCase> & { name: string; title: string },
  ): TestCase & { title: string } => ({
    seconds: 1,
    result: 'passed',
    file: 'r.xml',
    message: '',
    detail: '',
    suite: '',
    source: '',
    ...t,
  });

  it("finds each test's file and line, and a snippet only for the ones wanted", () => {
    const found = locate(
      [
        tc({
          name: 'r › draws',
          title: 'draws',
          suite: 'job-summary/render.test.ts',
          detail: 'x\n ❯ job-summary/render.test.ts:3:5',
        }),
        tc({ name: 'Swipe', title: 'Swipe', source: '.maestro/19_swipe.yaml' }),
        tc({ name: 'gone', title: 'gone', suite: 'gone.test.mjs' }),
      ],
      new Set(['r › draws', 'Swipe']),
      [...Object.keys(files), 'gone.txt'],
      (p) => {
        if (!(p in files)) throw new Error('ENOENT');
        return files[p];
      },
    );
    expect(found.get('r › draws')).toEqual({
      path: 'job-summary/render.test.ts',
      line: 2,
      code: [
        [2, "  it('draws', () => {", false],
        [3, '    expect(1).toBe(2);', true],
        [4, '  });', false],
      ],
    });
    expect(found.get('Swipe')).toMatchObject({ path: '.maestro/19_swipe.yaml', line: 1 });
    expect(found.get('gone')).toEqual({ path: '', line: 1, code: null });
  });

  it('reads each file once, and none for a test it could not place', () => {
    const reads: string[] = [];
    const found = locate(
      [
        tc({ name: 'one', title: 'one', suite: 'a.test.mjs' }),
        tc({ name: 'two', title: 'two', suite: 'a.test.mjs' }),
        tc({ name: 'x', title: 'x', suite: 'gone.test.mjs' }),
        tc({ name: 'y', title: 'y', suite: 'gone.test.mjs' }),
        tc({ name: 'z', title: 'z', suite: 'nowhere.test.mjs' }),
      ],
      new Set(['one', 'two', 'x', 'y', 'z']),
      ['a.test.mjs', 'gone.test.mjs'],
      (p) => {
        reads.push(p);
        if (p === 'gone.test.mjs') throw new Error('ENOENT');
        return "it('one', () => {});\nit('two', () => {});";
      },
    );
    expect(reads).toEqual(['a.test.mjs', 'gone.test.mjs']);
    expect(found.get('two')).toMatchObject({ path: 'a.test.mjs', line: 2 });
    expect(found.get('y')).toEqual({ path: 'gone.test.mjs', line: 1, code: null });
    expect(found.get('z')).toEqual({ path: '', line: 1, code: null });
  });

  it('starts a flow (.yaml or .yml) at its first line, and only a file ending in one', () => {
    const text: Record<string, string> = {
      '.maestro/20_keep.yml': "appId: x\n---\n- tapOn: 'Keep'",
      'e2e/config.yaml.spec.ts': "// x\nit('Keep', () => {});",
    };
    const found = locate(
      [
        tc({ name: 'flow', title: 'Keep', source: '.maestro/20_keep.yml' }),
        tc({ name: 'spec', title: 'Keep', suite: 'e2e/config.yaml.spec.ts' }),
      ],
      new Set(),
      Object.keys(text),
      (p) => text[p],
    );
    expect(found.get('flow')?.line).toBe(1);
    expect(found.get('spec')?.line).toBe(2);
  });

  it('leaves out a snippet of a file it could not read', () => {
    const found = locate(
      [tc({ name: 'a', title: 'a', suite: 'a.test.mjs' })],
      new Set(['a']),
      ['a.test.mjs'],
      () => {
        throw new Error('ENOENT');
      },
    );
    expect(found.get('a')).toEqual({ path: 'a.test.mjs', line: 1, code: null });
  });
});

describe('changedFiles', () => {
  const r = (sha: string, branch = 'main') => ({ sha, branch });

  it("diffs each run with its own branch's previous run, fetching the missing commits together", () => {
    const calls: string[][] = [];
    const changed = changedFiles(
      [r('a'), r('p1', 'pr'), r('b'), r('b'), r('p2', 'pr'), r('c')],
      (args) => {
        calls.push(args);
        if (
          args[0] === 'cat-file' &&
          calls.filter((c) => c[0] === 'fetch').length === 0 &&
          ['c', 'p2'].some((x) => args[2] === `${x}^{commit}`)
        ) {
          throw new Error('missing');
        }
        if (args[0] === 'diff') return `${args[2]}-${args[3]}.txt\n`;
        return '';
      },
    );
    expect(changed).toEqual([
      null,
      null,
      new Set(['a-b.txt']),
      new Set(),
      new Set(['p1-p2.txt']),
      new Set(['b-c.txt']),
    ]);
    expect(calls.filter((c) => c[0] === 'fetch')).toEqual([
      ['fetch', '--no-tags', '--depth=1', 'origin', 'p2', 'c'],
    ]);
    // Each commit a diff needs is looked for once, before the fetch, and
    // the missing ones again after it.
    expect(calls.filter((c) => c[0] === 'cat-file').map((c) => c[2])).toEqual([
      'a^{commit}',
      'b^{commit}',
      'p1^{commit}',
      'p2^{commit}',
      'c^{commit}',
      'p2^{commit}',
      'c^{commit}',
    ]);
  });

  it("can't tell for a commit it can't reach, one with no commit, or a diff that fails", () => {
    const changed = changedFiles([r('a'), r('x'), r('b'), r('c'), r('')], (args) => {
      if (args[0] === 'cat-file' && args[2] === 'x^{commit}') throw new Error('gone');
      if (args[0] === 'diff' && args[2] === 'b') throw new Error('bad diff');
      return '';
    });
    expect(changed).toEqual([null, null, null, null, null]);
    // Two runs with no commit are not the same commit, and git is never
    // asked about an empty one.
    const calls: string[][] = [];
    expect(
      changedFiles([r(''), r(''), r('a'), r('')], (args) => {
        calls.push(args);
        return '';
      }),
    ).toEqual([null, null, null, null]);
    expect(calls).toEqual([['cat-file', '-e', 'a^{commit}']]);
  });

  it('fetches and diffs nothing once its time is up', () => {
    const calls: string[][] = [];
    const changed = changedFiles(
      [r('a'), r('b')],
      (args) => {
        calls.push(args);
        if (args[0] === 'cat-file') throw new Error('missing');
        return '';
      },
      100,
      () => 200,
    );
    expect(changed).toEqual([null, null]);
    expect(calls.some((c) => c[0] === 'fetch' || c[0] === 'diff')).toBe(false);
  });

  it('is up at `until` itself, and diffs nothing then even with every commit at hand', () => {
    for (const now of [100, 200]) {
      const calls: string[][] = [];
      const changed = changedFiles(
        [r('a'), r('b')],
        (args) => {
          calls.push(args);
          if (args[0] === 'cat-file' && args[2] === 'b^{commit}') throw new Error('missing');
          return '';
        },
        100,
        () => now,
      );
      expect(changed).toEqual([null, null]);
      expect(calls.some((c) => c[0] === 'fetch' || c[0] === 'diff')).toBe(false);
    }
    const present: string[][] = [];
    expect(
      changedFiles(
        [r('a'), r('b')],
        (args) => {
          present.push(args);
          return '';
        },
        100,
        () => 100,
      ),
    ).toEqual([null, null]);
    expect(present.some((c) => c[0] === 'diff')).toBe(false);
  });
});
