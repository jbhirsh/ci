import ts from 'typescript';
import { describe, expect, it } from 'vitest';
import { parseJsonc } from './jsonc.ts';
import { keyLines, knipSuppressions, suppressionTags } from './suppressions.ts';

const fixOf = (config: unknown, tracked: string[] = []) =>
  knipSuppressions(config, tracked).map((s) => s.fix);

describe('knipSuppressions, the advice for each option', () => {
  it.each([
    [{ ignore: ['a'] }, 'delete it: delete each file it names, or reach it from an `entry`.'],
    [{ ignoreFiles: ['a'] }, 'delete it: delete each file it names, or reach it from an `entry`.'],
    [
      { ignoreGlobalBinaries: ['a'] },
      "delete it, and list each binary's package in devDependencies.",
    ],
    [
      { ignoreUnresolved: ['a'] },
      'delete it, and fix each import path, or the `paths` alias it needs.',
    ],
    [{ ignoreWorkspaces: ['a'] }, 'delete it, and give each workspace its `entry`.'],
    [{ tags: ['a'] }, /^delete it, and delete each unused export/],
    [{ ignoreMembers: ['a'] }, /^delete it, and delete each unused export/],
    [{ cycles: { allow: ['a'] } }, 'delete it, and break each cycle.'],
    [{ ignoreSomethingNew: ['a'] }, 'delete it, and fix what it hides.'],
    [{ vitest: false }, 'delete it, so the plugin reads its config.'],
  ])('says, for %j, how to fix it', (config, fix) => {
    const [got] = fixOf(config);
    if (typeof fix === 'string') expect(got).toBe(fix);
    else expect(got).toMatch(fix);
  });
});

describe('knipSuppressions, what it shows of a value', () => {
  const valuesOf = (config: unknown) => knipSuppressions(config, []).map((s) => s.values);

  it('shows strings as they are, anything else as JSON, an object by its keys', () => {
    expect(valuesOf({ ignore: ['a', 1, { b: 2 }, null] })).toEqual([['a', '1', '{"b":2}', 'null']]);
    expect(valuesOf({ ignore: { src: 1, lib: 2 } })).toEqual([['src', 'lib']]);
    expect(valuesOf({ ignore: 5 })).toEqual([['5']]);
    expect(valuesOf({ ignore: 'x' })).toEqual([['"x"']]);
    expect(valuesOf({ include: true })).toEqual([['true']]);
  });
});

describe('knipSuppressions, a plugin config that names no tracked file', () => {
  const found = (config: unknown, tracked?: string[]) =>
    knipSuppressions(config, tracked).map((s) => s.path.join('.'));

  it('is flagged when nothing is tracked, whatever form the config takes', () => {
    expect(found({ vitest: 'missing.config.ts' })).toEqual(['vitest']);
    expect(found({ vitest: ['missing.config.ts'] })).toEqual(['vitest']);
    expect(found({ vitest: { config: 'missing.config.ts' } })).toEqual(['vitest']);
    expect(found({ vitest: { config: 'Stryker was here' } })).toEqual(['vitest']);
  });

  it('is fine when any one of its globs names a tracked file', () => {
    expect(found({ vitest: ['a.ts', 'b.ts'] }, ['a.ts'])).toEqual([]);
    expect(found({ vitest: 'a.ts' }, ['a.ts'])).toEqual([]);
  });
});

describe('suppressionTags, on its edges', () => {
  it('reads a comment that opens JSX text, even one right after the tag', () => {
    expect(suppressionTags('const P = () => <p>// @beta</p>;', ts, 'a.tsx')).toEqual([]);
    expect(suppressionTags('const P = () => <p> // @beta</p>;', ts, 'a.tsx')).toEqual([]);
    expect(suppressionTags('const P = () => <p>\n  /* @alias */\n</p>;', ts, 'a.jsx')).toEqual([]);
  });

  it('reads a block comment after code on its line, and lists comments in file order', () => {
    expect(suppressionTags('const z = 1; /* @public */\n', ts)).toEqual([
      { tag: '@public', line: 1 },
    ]);
    expect(suppressionTags('function f() {\n  /* @beta */\n  g();\n} /* @alias */\n', ts)).toEqual([
      { tag: '@beta', line: 2 },
      { tag: '@alias', line: 4 },
    ]);
  });

  it('reads a tag only inside the comment that holds it', () => {
    expect(suppressionTags("// plain\nfoo('@public');\n", ts)).toEqual([]);
    expect(suppressionTags('x;\n/* a */@public\nclass A {}\n', ts)).toEqual([]);
  });
});

describe('keyLines, on layout', () => {
  const sep = '\0';
  const text = [
    '{',
    ' /* one',
    ' two */ "a": 1,',
    ' // note',
    ' "b": [ {"x": 1}, {"x": 2, "y": [3, {"z": 0}]} ],',
    ' "a": 5, "s\\"q": {"x": 1}',
    '}',
  ].join('\n');

  it('counts the lines of comments, and gives each path its first place', () => {
    const lines = keyLines(text);
    expect(lines.get('a')).toBe(3);
    expect(lines.get('b')).toBe(5);
    expect(lines.get(['s"q', 'x'].join(sep))).toBe(6);
  });

  it('follows array positions, through commas of the objects inside them', () => {
    const lines = keyLines(text);
    expect(lines.get(['b', '0', 'x'].join(sep))).toBe(5);
    expect(lines.get(['b', '1', 'x'].join(sep))).toBe(5);
    expect(lines.get(['b', '1', 'y', '1', 'z'].join(sep))).toBe(5);
    expect(lines.get(['b', '1', 'y', '0'].join(sep))).toBeUndefined();
  });

  it('finds a key whose colon comes after a comment or a newline', () => {
    const lines = keyLines('{ "a"\n /* c */ : 1,\n "b": 2 }');
    expect(lines.get('a')).toBe(1);
    expect(lines.get('b')).toBe(3);
  });

  it('finds no key in a lone string, or in the strings of an array', () => {
    expect([...keyLines('"x"')]).toEqual([]);
    expect([...keyLines('["a", "b"]')]).toEqual([]);
  });

  it('reads past an unterminated comment, and lines that end a file', () => {
    expect(keyLines('{ "a": 1 } /* never ends').get('a')).toBe(1);
    expect(keyLines('{ "a": 1 } // to the end').get('a')).toBe(1);
    expect(keyLines('{ "a": 1 }\n\n').get('a')).toBe(1);
  });
});

describe('parseJsonc, on a star outside a comment', () => {
  it('is read as JSON, not as the start of a comment', () => {
    let message = '';
    try {
      parseJsonc('[1*2]');
    } catch (error) {
      message = (error as Error).message;
    }
    expect(message).not.toBe('');
    expect(message).not.toContain('Unterminated');
  });
});
