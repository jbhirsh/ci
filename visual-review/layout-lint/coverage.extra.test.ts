import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  checkAcknowledged,
  checkCoverage,
  coverageFailures,
  holdsNewLiteral,
  mainSource,
  measuredLabels,
  newEntries,
  runCoverage,
  stringsOf,
  uncovered,
  writeCoverage,
} from './coverage.ts';
import type { Entry } from './coverage.ts';
import { inventoryKey, taken } from './inventory.ts';

const e = (role: string, name: string): Entry => ({ role, name });
const tmp = () => mkdtempSync(path.join(tmpdir(), 'covx-'));
const sorted = (s: Set<string>) => [...s].sort();

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  taken.clear();
});

describe('stringsOf: what counts as a literal', () => {
  it('keeps text of four characters with three letters in a row, trimmed', () => {
    expect(sorted(stringsOf(`a = "abc"; b = "ab12"; c = "abcd"; d = "  wxyz  "; e = "a b c d"`))).toEqual([
      'abcd',
      'wxyz',
    ]);
  });
  it('reads escapes in strings and templates, and a string cut off by a new line', () => {
    expect(
      sorted(stringsOf('a = "he\\"llo wor"; b = `ab\\`cd efgh`; c = "unfinished words\nd = "next words"')),
    ).toEqual(['ab`cd efgh', 'he"llo wor', 'next words', 'unfinished words']);
  });
  it('skips line and block comments, one that never ends too, and reads on after one', () => {
    expect(sorted(stringsOf('// "hidden words"\n"shown one" /* "hidden two" */ "shown two"'))).toEqual([
      'shown one',
      'shown two',
    ]);
    expect(sorted(stringsOf('"before it" /* "never closed words" "more words"'))).toEqual(['before it']);
    expect(sorted(stringsOf('/* "hidden" */"shown after"'))).toEqual(['shown after']);
    expect(sorted(stringsOf('"a one" // "b two"'))).toEqual(['a one']);
  });
  it('skips a regular expression where one can stand, with its class, escape and end of line', () => {
    const code = [
      '/"start regex"/.test(x); a = "one one";',
      'b = /[/"]class regex"/; c = "two two";',
      'd = /\\/"esc regex"/; e = "three three";',
      'f =\n  /"after space regex"/; g = "four four";',
    ].join('\n');
    expect(sorted(stringsOf(code))).toEqual(['four four', 'one one', 'three three', 'two two']);
  });
  it('reads a slash after a name or a bracket as a division', () => {
    expect(sorted(stringsOf('a / "after name" / b; (c) / "after paren" / d; e[1] / "after index"'))).toEqual([
      'after index',
      'after name',
      'after paren',
    ]);
  });
  it('reads a regular expression cut off by a new line, and goes on', () => {
    expect(sorted(stringsOf('x = /unfinished\n"shown here"'))).toEqual(['shown here']);
  });
  it('follows holes, braces inside a hole, and a stray closing brace', () => {
    expect(sorted(stringsOf('`top text ${ {a: "in obj"} } bottom text ${`nested text`} tail text`'))).toEqual([
      'bottom text',
      'in obj',
      'nested text',
      'tail text',
      'top text',
    ]);
    expect(sorted(stringsOf('} "stray words" `after tick` x'))).toEqual(['after tick', 'stray words']);
    expect(sorted(stringsOf('{ { } } "plain words"'))).toEqual(['plain words']);
  });
  it('reads a dollar that opens no hole as text', () => {
    expect(sorted(stringsOf('`cost $5 each` `plain $ words`'))).toEqual(['cost $5 each', 'plain $ words']);
    expect(sorted(stringsOf('`a ${x}${y} done here`'))).toEqual(['done here']);
  });
});

describe('holdsNewLiteral', () => {
  it('needs a literal of ten characters, as whole words', () => {
    expect(holdsNewLiteral('x abcdefghi y', ['abcdefghi'])).toBe(false);
    expect(holdsNewLiteral('x abcdefghij y', ['abcdefghij'])).toBe(true);
    expect(holdsNewLiteral('xabcdefghijy', ['abcdefghij'])).toBe(false);
  });
});

describe('newEntries', () => {
  it('keeps the first of two of a role, and a control over text whichever comes first', () => {
    expect(newEntries([e('text', 'Time'), e('text', 'time')], [])).toEqual([e('text', 'Time')]);
    expect(newEntries([e('button', 'Time'), e('button', 'time')], [])).toEqual([e('button', 'Time')]);
    expect(newEntries([e('button', 'Time'), e('text', 'time')], [])).toEqual([e('button', 'Time')]);
    expect(newEntries([e('text', 'Time'), e('button', 'time')], [])).toEqual([e('button', 'time')]);
    expect(newEntries([e('text', '...'), e('text', '')], [])).toEqual([]);
  });
});

describe('uncovered and numbers', () => {
  it('reads a number of several digits as one number', () => {
    expect(uncovered([e('button', 'Show 12 items')], ['Show 3 items'])).toEqual([]);
    expect(uncovered([e('button', 'Show 12 items')], ['Show 3 3 items'])).toHaveLength(1);
  });
});

describe('checkAcknowledged', () => {
  it('refuses anything but names with a reason of three letters or more, each', () => {
    expect(checkAcknowledged('f', undefined)).toEqual({});
    expect(checkAcknowledged('f', {})).toEqual({});
    expect(checkAcknowledged('f', { a: 'abc', b: 'no screen' })).toEqual({
      a: 'abc',
      b: 'no screen',
    });
    for (const bad of [null, 'text', 0, [], { a: 5 }, { a: 'ab' }, { a: 'abc', b: 'ab' }, { a: 'abc', b: 7 }])
      expect(() => checkAcknowledged('f', bad)).toThrow('"coverageNotShown"');
  });
});

describe('measuredLabels', () => {
  const result = (name: string, labels: string[]) =>
    JSON.stringify({
      name,
      build: {
        width: 10,
        height: 10,
        items: labels.map((label, i) => ({
          id: `i${i}`,
          label,
          kind: 'text',
          box: { x: 0, y: 0, w: 1, h: 1 },
        })),
      },
      buildFile: `${name}.png`,
    });
  it('reads the build labels of every result, skipping empty ones and other files', () => {
    const dir = tmp();
    writeFileSync(path.join(dir, 'a-lint.json'), result('a', ['One', '', 'Two']));
    writeFileSync(path.join(dir, 'b-lint.json'), result('b', ['Three']));
    writeFileSync(path.join(dir, 'c.json'), 'not json');
    writeFileSync(path.join(dir, 'coverage.json'), '{}');
    expect(measuredLabels(dir).sort()).toEqual(['One', 'Three', 'Two']);
    expect(measuredLabels(path.join(dir, 'missing'))).toEqual([]);
  });
});

describe('the written result', () => {
  it('reads back what was written, and nothing when it is missing, broken or odd', () => {
    const dir = tmp();
    expect(coverageFailures(dir)).toEqual([]);
    writeCoverage(dir, { failures: ['a', 'b'], checked: 2 });
    expect(coverageFailures(dir)).toEqual(['a', 'b']);
    writeFileSync(path.join(dir, 'coverage.json'), '{"failures":["a",5,null,"b"]}');
    expect(coverageFailures(dir)).toEqual(['a', 'b']);
    writeFileSync(path.join(dir, 'coverage.json'), '{"failures":"a"}');
    expect(coverageFailures(dir)).toEqual([]);
    writeFileSync(path.join(dir, 'coverage.json'), 'nope');
    expect(coverageFailures(dir)).toEqual([]);
  });
});

/** A fetch answering by address: text, or a status for a missing file. */
function serve(files: Record<string, string>) {
  const asked: string[] = [];
  vi.stubGlobal('fetch', (u: URL | string) => {
    const href = String(u);
    asked.push(href);
    if (!(href in files)) return Promise.resolve({ ok: false, text: () => Promise.resolve('NOT FOUND TEXT') });
    return Promise.resolve({ ok: true, text: () => Promise.resolve(files[href]) });
  });
  return asked;
}

describe('mainSource', () => {
  it('reads the page, its scripts and the chunks they name, by quote and relative path', async () => {
    const asked = serve({
      'http://m/dir/':
        '<script src="assets/app.js"></script><link href="side.js"><img src="x.png"><script src="/root.js">',
      'http://m/dir/assets/app.js':
        'A import("./c1.js"); import("../up.js"); import(`/abs.js`); import(\'plain.js\'); skip("skip.jsx"); see unq.js" end; self("app.js")',
      'http://m/dir/side.js': 'SIDE',
      'http://m/root.js': 'ROOT',
      'http://m/dir/assets/c1.js': 'C1',
      'http://m/dir/up.js': 'UP',
      'http://m/abs.js': 'ABS',
      'http://m/dir/assets/plain.js': 'PLAIN',
    });
    const text = await mainSource('http://m/dir/');
    expect(text.split('\n').sort()).toEqual(
      [
        'A import("./c1.js"); import("../up.js"); import(`/abs.js`); import(\'plain.js\'); skip("skip.jsx"); see unq.js" end; self("app.js")',
        'ABS',
        'C1',
        'PLAIN',
        'ROOT',
        'SIDE',
        'UP',
      ].sort(),
    );
    expect(asked.filter((a) => a.endsWith('app.js'))).toHaveLength(1);
    expect(asked).not.toContain('http://m/dir/assets/skip.jsx');
    expect(asked.some((a) => a.includes('unq'))).toBe(false);
    expect(asked.some((a) => a.endsWith('x.png'))).toBe(false);
  });

  it('leaves out a script that is not found, and reads nothing from a page that names none', async () => {
    serve({
      'http://m/': '<script src="/gone.js"><script src="/ok.js">',
      'http://m/ok.js': 'OKAY',
    });
    expect(await mainSource('http://m/')).toBe('OKAY');
    serve({ 'http://m/': '<p>none</p>' });
    expect(await mainSource('http://m/')).toBe('');
  });

  it('stops after 200 scripts', async () => {
    const files: Record<string, string> = {
      'http://m/': '<script src="/0.js">',
      'http://m/0.js': Array.from({ length: 300 }, (_, i) => `"/c${i}.js"`).join(' '),
    };
    for (let i = 0; i < 300; i++) files[`http://m/c${i}.js`] = 'x';
    const asked = serve(files);
    await mainSource('http://m/');
    expect(asked.filter((a) => a.endsWith('.js'))).toHaveLength(200);
  });
});

describe('checkCoverage, reading and comparing', () => {
  const browser =
    (opened: string[], pages: Record<string, Entry[]> = {}) =>
    () => {
      let url = '';
      return Promise.resolve({
        newPage: () =>
          Promise.resolve({
            goto: (u: string) => Promise.resolve((opened.push(u), (url = u))),
            evaluate: () => Promise.resolve(pages[url] ?? []),
          }),
        close: () => Promise.resolve(undefined),
      } as never);
    };
  const manifest = (states: object[]) => ({ out: tmp(), states }) as unknown as Parameters<typeof checkCoverage>[0];

  it('reads each page once, with the steps main is given, the steps of the state, none, and the lenient ones', async () => {
    serve({});
    const A = [{ run: 'a' }];
    const B = [{ run: 'b' }];
    const size = [402, 874] as const;
    taken.set(inventoryKey('http://b/', A, ...size), [e('button', 'Time')]);
    taken.set(inventoryKey('http://m/', B, ...size), [e('button', 'Time')]);
    taken.set(inventoryKey('http://m/', [], ...size), []);
    taken.set(inventoryKey('http://m/', A, ...size, { lenient: true }), []);
    const opened: string[] = [];
    const r = await checkCoverage(
      manifest([
        {
          name: 's',
          url: 'http://b/',
          main: 'http://m/',
          steps: A,
          mainSteps: B,
          notChecked: 'why',
        },
      ]),
      {},
      browser(opened),
    );
    expect(opened).toEqual([]);
    expect(r).toEqual({ failures: [], checked: 1 });
  });

  it('reads two states that share a page once, and counts what the build had', async () => {
    serve({});
    const opened: string[] = [];
    const r = await checkCoverage(
      manifest([
        { name: 'a', url: 'http://b/', main: 'http://m/', notChecked: 'why' },
        { name: 'b', url: 'http://b/', main: 'http://m/', notChecked: 'why' },
      ]),
      {},
      browser(opened, { 'http://b/': [e('button', 'One'), e('button', 'Two')] }),
    );
    expect(opened.filter((u) => u === 'http://b/')).toHaveLength(1);
    expect(opened.filter((u) => u === 'http://m/')).toHaveLength(2);
    expect(r.checked).toBe(2);
    expect(r.failures).toHaveLength(2);
  });

  it('counts a name as new html only when the build code holds a literal main lacks, when both could be read', async () => {
    serve({
      'http://b/': '<script src="/b.js">',
      'http://b/b.js': 'x="Brand new label here"; y="Shared old words"',
      'http://m/': '<script src="/m.js">',
      'http://m/m.js': 'y="Shared old words"',
    });
    const pages = {
      'http://b/': [e('button', 'Brand new label here'), e('button', 'Other control name')],
      'http://m/': [],
    };
    const r = await checkCoverage(
      manifest([{ name: 'a', url: 'http://b/', main: 'http://m/', notChecked: 'why' }]),
      {},
      browser([], pages),
    );
    expect(r.failures).toHaveLength(1);
    expect(r.failures[0]).toContain('Brand new label here');
  });

  it('falls back to the pages when the code cannot be read', async () => {
    vi.stubGlobal('fetch', () => {
      return Promise.reject(new Error('offline'));
    });
    const r = await checkCoverage(
      manifest([{ name: 'a', url: 'http://b/', main: 'http://m/', notChecked: 'why' }]),
      {},
      browser([], { 'http://b/': [e('button', 'One'), e('button', 'Two')], 'http://m/': [] }),
    );
    expect(r.failures).toHaveLength(2);
  });
});

describe('runCoverage', () => {
  it('writes the result, prints it, and returns 1 only when something is not shown', async () => {
    vi.stubGlobal('fetch', () => {
      return Promise.reject(new Error('offline'));
    });
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const open = (pages: Record<string, Entry[]>) => () => {
      let url = '';
      return Promise.resolve({
        newPage: () =>
          Promise.resolve({
            goto: (u: string) => Promise.resolve((url = u)),
            evaluate: () => Promise.resolve(pages[url] ?? []),
          }),
        close: () => Promise.resolve(undefined),
      } as never);
    };
    const m = {
      out: tmp(),
      states: [{ name: 'a', url: 'http://b/', main: 'http://m/', notChecked: 'why' }],
    } as unknown as Parameters<typeof runCoverage>[0];
    expect(await runCoverage(m, {}, open({ 'http://b/': [e('button', 'One'), e('button', 'Two')] }))).toBe(1);
    expect(log.mock.calls[0][0]).toMatch(/^coverage\n {2}coverage: "One" .*\n {2}coverage: "Two" /);
    expect(coverageFailures(m.out)).toHaveLength(2);
    expect(await runCoverage(m, {}, open({}))).toBe(0);
    expect(log.mock.calls[1][0]).toBe('coverage: every new name in the build is shown by a state (0 read)');
    expect(coverageFailures(m.out)).toEqual([]);
  });
});

describe('stringsOf: more edges', () => {
  it('reads a brace in a template as text, and a star as no comment', () => {
    expect(sorted(stringsOf('`ab{cd efgh` x = a*b; y = "after star"'))).toEqual(['ab{cd efgh', 'after star']);
  });
  it('ends a comment at the first star-slash after its opening, and not before', () => {
    expect(sorted(stringsOf('/*/ "hidden words" */ "shown here"'))).toEqual(['shown here']);
  });
  it('reads nothing after a comment that never ends', () => {
    expect(sorted(stringsOf('a /* "never closed words"'))).toEqual([]);
  });
  it('stops a string, a comment and a regular expression at the end of the text', () => {
    expect(sorted(stringsOf('x = "unfinished'))).toEqual(['unfinished']);
    expect(sorted(stringsOf('x = 1 // no new line'))).toEqual([]);
    expect(sorted(stringsOf('x = /abc'))).toEqual([]);
  });
  it('keeps a slash inside a character class of a regular expression', () => {
    expect(sorted(stringsOf('/[a/"x y z w"]/; "after it"'))).toEqual(['after it']);
    expect(sorted(stringsOf('/[/]"x y z w"]/; "after it"'))).toEqual(['after it']);
  });
});

describe('checkAcknowledged: more', () => {
  it('refuses a number, and a reason that is not text', () => {
    expect(() => checkAcknowledged('f', 5)).toThrow('"coverageNotShown"');
    expect(() => checkAcknowledged('f', true)).toThrow('"coverageNotShown"');
    expect(() => checkAcknowledged('f', { a: ['abc'] })).toThrow('"coverageNotShown"');
  });
});

describe('checkCoverage: the page it opens', () => {
  const manifest = (states: object[]) => ({ out: tmp(), states }) as unknown as Parameters<typeof checkCoverage>[0];
  it('opens each page at the size of the state, dark, and closes the browser', async () => {
    serve({});
    const seen: unknown[] = [];
    let closed = 0;
    const open = () =>
      Promise.resolve({
        newPage: (o: unknown) => {
          seen.push(o);
          return Promise.resolve({ goto: () => Promise.resolve(undefined), evaluate: () => Promise.resolve([]) });
        },
        close: () => Promise.resolve(void closed++),
      } as never);
    await checkCoverage(
      manifest([
        {
          name: 'a',
          url: 'http://b/',
          main: 'http://m/',
          width: 500,
          height: 700,
          notChecked: 'why',
        },
      ]),
      {},
      open,
    );
    expect(seen.length).toBeGreaterThan(0);
    for (const o of seen)
      expect(o).toEqual({
        viewport: { width: 500, height: 700 },
        deviceScaleFactor: 1,
        colorScheme: 'dark',
      });
    expect(closed).toBe(seen.length);
  });
  it('reads a state with no steps without opening a page, when its readings were taken', async () => {
    serve({});
    const size = [402, 874] as const;
    taken.set(inventoryKey('http://b/', [], ...size), [e('button', 'Time')]);
    taken.set(inventoryKey('http://m/', [], ...size), [e('button', 'Time')]);
    taken.set(inventoryKey('http://m/', [], ...size, { lenient: true }), []);
    const opened: string[] = [];
    const open = () => {
      opened.push('opened');
      return Promise.resolve({
        newPage: () => Promise.resolve({ goto: () => Promise.resolve(undefined), evaluate: () => Promise.resolve([]) }),
        close: () => Promise.resolve(undefined),
      } as never);
    };
    const r = await checkCoverage(
      manifest([{ name: 'a', url: 'http://b/', main: 'http://m/', notChecked: 'why' }]),
      {},
      open,
    );
    expect(opened).toEqual([]);
    expect(r.failures).toEqual([]);
  });
  it('reads main code for the words main already has', async () => {
    serve({
      'http://b/': '<script src="/b.js">',
      'http://b/b.js': 'x="Shared sentence here"',
      'http://m/': '<script src="/m.js">',
      'http://m/m.js': 'x="Shared sentence here"',
    });
    const open = () => {
      let url = '';
      return Promise.resolve({
        newPage: () =>
          Promise.resolve({
            goto: (u: string) => Promise.resolve((url = u)),
            evaluate: () => Promise.resolve(url === 'http://b/' ? [e('button', 'Shared sentence here')] : []),
          }),
        close: () => Promise.resolve(undefined),
      } as never);
    };
    const r = await checkCoverage(
      manifest([{ name: 'a', url: 'http://b/', main: 'http://m/', notChecked: 'why' }]),
      {},
      open,
    );
    expect(r.failures).toEqual([]);
  });
});
