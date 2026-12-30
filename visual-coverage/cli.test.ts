import { mkdirSync, mkdtempSync, readFileSync, renameSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { fixtureReport, main, run as runCli, textOf } from './cli.ts';
import { readFacts } from './read.ts';
import { typescriptFor } from '../comment-only/git.ts';
import type { Json } from '../lib/test-json.ts';

// Loads TypeScript, so no one test waits for it.
typescriptFor();

/** A collected folder: two shots, an offered list of three keys. */
function folder(extra: { lines?: string[]; offered?: object; exceptions?: unknown } = {}) {
  const dir = mkdtempSync(path.join(tmpdir(), 'cov-cli-'));
  mkdirSync(path.join(dir, 'a-snapshots'), { recursive: true });
  mkdirSync(path.join(dir, 'coverage'));
  writeFileSync(path.join(dir, 'a-snapshots/home.png'), 'home');
  writeFileSync(path.join(dir, 'a-snapshots/err.png'), 'err');
  const lines = extra.lines ?? [
    JSON.stringify({
      name: 'route-home-dark',
      path: '/',
      open: [],
      pngs: ['a-snapshots/home.png'],
      generated: true,
    }),
    JSON.stringify({
      name: 'error',
      path: '/err',
      open: [],
      pngs: ['a-snapshots/err.png'],
      generated: false,
      why: 'error',
    }),
  ];
  writeFileSync(path.join(dir, 'coverage/shots-0.jsonl'), `${lines.join('\n')}\n`);
  writeFileSync(
    path.join(dir, 'coverage/offered-0.json'),
    JSON.stringify(
      extra.offered ?? {
        offered: [
          { key: '/', steps: [] },
          { key: '/ › dialog:Add', steps: [{ name: 'Add' }] },
        ],
        skipped: ['/: "Delete" (a destructive name)'],
        capped: [],
        failed: {},
      },
    ),
  );
  const exceptions = path.join(dir, 'visual-coverage.json');
  if (extra.exceptions !== undefined) writeFileSync(exceptions, JSON.stringify(extra.exceptions));
  return { dir, exceptions };
}

describe('readFacts', () => {
  it('reads shots one a picture, takes hashes from the pictures, and merges the crawl', () => {
    const { dir } = folder();
    const f = readFacts(dir, undefined);
    expect(f.offered).toEqual([
      { key: '/', via: 'a link' },
      { key: '/ › dialog:Add', via: 'clicking Add' },
    ]);
    expect(f.pngs.has('a-snapshots/home.png')).toBe(true);
    expect((f.sidecar as { shots: { hash: string }[] }).shots.map((s) => s.hash.length)).toEqual([64, 64]);
    expect(f.skipped).toHaveLength(1);
  });

  it('keeps the page each project found a key on, and the pages each looked inside', () => {
    const one = (project: string | undefined, path: unknown) => ({
      project,
      looked: [String(path)],
      offered: [{ key: '/g/:id › region:Rules', steps: [], path }],
    });
    const { dir } = folder({ offered: one('-web-linux.png', '/g/a') });
    writeFileSync(path.join(dir, 'coverage/offered-1.json'), JSON.stringify(one('-web-linux.png', '/g/c')));
    writeFileSync(path.join(dir, 'coverage/offered-2.json'), JSON.stringify(one('-phone-linux.png', '/g/b')));
    writeFileSync(path.join(dir, 'coverage/offered-3.json'), JSON.stringify(one(undefined, '/g/d')));
    writeFileSync(path.join(dir, 'coverage/offered-4.json'), JSON.stringify(one('-bare-linux.png', 7)));
    const f = readFacts(dir, undefined);
    expect(f.offered[0]?.at).toEqual({ '-web-linux.png': '/g/c', '-phone-linux.png': '/g/b' });
    expect(f.looked).toEqual({
      '-web-linux.png': ['/g/a', '/g/c'],
      '-phone-linux.png': ['/g/b'],
      '-bare-linux.png': ['7'],
    });
  });

  it('does not throw on a null line', () => {
    const { dir } = folder({ lines: ['null', '[1]'] });
    expect(() => readFacts(dir, undefined)).not.toThrow();
  });

  it('keeps a line that is not JSON for compare to report, and a missing exceptions file is none', () => {
    const { dir } = folder({ lines: ['not json'] });
    expect((readFacts(dir, path.join(dir, 'nope.json')).sidecar as { shots: unknown[] }).shots).toEqual(['not json']);
  });
});

describe('main', () => {
  it('reports the unshot key and fails on it', () => {
    const { dir } = folder();
    const out: string[] = [];
    expect(main(['report', dir], (s) => out.push(s))).toBe(1);
    expect(out.join('\n')).toContain('✗ unshot: / › dialog:Add (reached by clicking Add) has no shot');
    expect(out.join('\n')).toContain('Shot, but not found by the crawl (fine): /err');
  });

  it('is clean with an exception CI could not shoot, and writes json when asked', () => {
    const { dir, exceptions } = folder({
      offered: {
        offered: [{ key: '/ › dialog:Add', steps: [] }],
        failed: { '/ › dialog:Add': 'no' },
      },
      exceptions: { exceptions: { '/ › dialog:Add': 'the browser prompt' } },
    });
    const json = path.join(dir, 'out.json');
    expect(main(['report', dir, '--exceptions', exceptions, '--json', json], () => {})).toBe(0);
    expect((JSON.parse(readFileSync(json, 'utf8')) as Json).exceptionCount).toBe(1);
  });

  it('prints the GIF verdict, failing only when enforcing', () => {
    const api = (args: string[]) =>
      args.some((a) => a.includes('/files'))
        ? JSON.stringify({ filename: 'src/A.tsx', status: 'modified', patch: '+animate-spin' })
        : JSON.stringify({ body: '' });
    const out: string[] = [];
    expect(main(['gif', 'o/r', '5'], (s) => out.push(s), api)).toBe(0);
    expect(out[0]).toContain('PR GIFs needed: motion added in src/A.tsx');
    expect(out[0]).toContain('✗ the PR adds or changes no GIF scenario');
    expect(main(['gif', 'o/r', '5', '--enforce'], () => {}, api)).toBe(1);
    const none = (args: string[]) =>
      args.some((a) => a.includes('/files'))
        ? JSON.stringify({ filename: 'a.md', status: 'modified', patch: '+x' })
        : JSON.stringify({ body: null });
    const quiet: string[] = [];
    expect(main(['gif', 'o/r', '5', '--enforce'], (s) => quiet.push(s), none)).toBe(0);
    expect(quiet[0]).toBe('PR GIFs needed: no (no motion added; new screens are held by PR / Visual changes).');
  });

  it('prints usage for anything else', () => {
    const out: string[] = [];
    expect(main([], (s) => out.push(s))).toBe(2);
    expect(out[0]).toContain('usage');
  });
});

describe('textOf', () => {
  it('says so when nothing is wrong', () => {
    expect(textOf({ findings: [], extra: [], exceptionCount: 0, handwrittenCount: 2 }, [], [])).toBe(
      'Visual coverage: every screen and sheet the app offers has a shot.\nExceptions: 0. Handwritten scenarios: 2.',
    );
  });
});

describe('main, each condition on its own', () => {
  const api =
    (body: string | null, patch = '+animate-spin') =>
    (args: string[]) =>
      args.some((a) => a.includes('/files'))
        ? JSON.stringify({ filename: 'src/A.tsx', status: 'modified', patch })
        : JSON.stringify({ body });

  it.each([
    [['gif']],
    [['gif', 'o/r']],
    [['gif', 'o/r', 'x']],
    [['gif', 'o/r', '5x']],
    [['gif', 'o/r', 'x5']],
    [['report']],
    [['other', 'dir']],
  ])('prints usage for %j', (argv) => {
    const out: string[] = [];
    expect(main(argv, (s) => out.push(s), api(''))).toBe(2);
    expect(out[0]).toContain('usage');
  });

  it('takes a PR number of more than one digit', () => {
    const out: string[] = [];
    expect(main(['gif', 'o/r', '42'], (s) => out.push(s), api(''))).toBe(0);
    expect(out[0]).toContain('PR GIFs needed: motion added');
  });

  it('says a GIF is present, and passes even when enforcing', () => {
    const out: string[] = [];
    const body = '<!-- pr-gif:spin --><!-- /pr-gif:spin -->';
    const both = (args: string[]) =>
      args.some((a) => a.includes('/files'))
        ? [
            { filename: 'src/A.tsx', status: 'modified', patch: '+animate-spin' },
            { filename: 'job-summary/gif/scenarios/spin.ts', status: 'added', patch: '+x' },
          ]
            .map((f) => JSON.stringify(f))
            .join('\n')
        : JSON.stringify({ body });
    expect(main(['gif', 'o/r', '5', '--enforce'], (s) => out.push(s), both)).toBe(0);
    expect(out[0]).toMatch(/Present\.$/);
  });

  it('heads the report with its count, and lists what was skipped or cut short', () => {
    const { dir } = folder({
      offered: {
        offered: [{ key: '/ › dialog:Add', steps: [] }],
        skipped: ['a: "Delete"'],
        capped: ['pages: 120'],
        failed: {},
      },
    });
    const out: string[] = [];
    main(['report', dir], (s) => out.push(s));
    expect(out[0]).toContain('Visual coverage: 1 finding(s)');
    expect(out[0]).toContain('  skipped (never activated): a: "Delete"');
    expect(out[0]).toContain('  cut short: pages: 120');
  });

  it('reads the exceptions only after the flag, and the json from any place', () => {
    const { dir, exceptions } = folder({
      offered: {
        offered: [{ key: '/ › dialog:Add', steps: [] }],
        failed: { '/ › dialog:Add': 'x' },
      },
      exceptions: { exceptions: { '/ › dialog:Add': 'the browser prompt' } },
    });
    const out: string[] = [];
    // a bare path is not the exceptions file
    main(['report', dir, exceptions], (s) => out.push(s));
    expect(out[0]).toContain('1 finding(s)');
    const json = path.join(dir, 'first.json');
    main(['report', dir, '--json', json], () => {});
    expect((JSON.parse(readFileSync(json, 'utf8')) as Json).findings).toHaveLength(1);
  });
});

describe('textOf, no skipped line when none', () => {
  it('prints a line for each extra key', () => {
    const text = textOf({ findings: [], extra: ['/a', '/b'], exceptionCount: 1, handwrittenCount: 0 }, [], []);
    expect(text).toContain('Shot, but not found by the crawl (fine): /a, /b');
    expect(text).not.toContain('skipped');
  });
});

describe('readFacts, hostile data', () => {
  const offeredOf = (o: unknown) => folder({ offered: o as object });

  it('survives an offered file of any shape', () => {
    for (const o of [
      { offered: 'x', skipped: 'x', capped: 'x', failed: null },
      {
        offered: [null, 3, { key: 4 }, { key: 'k', steps: 'x' }, { key: 'j', steps: [null, { name: 'A' }] }],
      },
      [],
    ]) {
      const f = readFacts(offeredOf(o).dir, undefined);
      expect(Array.isArray(f.offered)).toBe(true);
    }
    const f = readFacts(
      offeredOf({
        offered: [
          { key: 'k', steps: 'x' },
          { key: 'j', steps: [null, { name: 'A' }] },
        ],
      }).dir,
      undefined,
    );
    expect(f.offered).toEqual([
      { key: 'k', via: 'a link' },
      { key: 'j', via: 'clicking undefined then A' },
    ]);
  });

  it('keeps each project that found a key, and none from a file that names none', () => {
    const { dir } = offeredOf({ offered: [{ key: 'k' }, { key: 'j' }], project: '-b.png' });
    writeFileSync(
      path.join(dir, 'coverage/offered-1.json'),
      JSON.stringify({ offered: [{ key: 'k' }], project: '-a.png' }),
    );
    writeFileSync(path.join(dir, 'coverage/offered-2.json'), JSON.stringify({ offered: [{ key: 'm' }], project: 5 }));
    expect(readFacts(dir, undefined).offered).toEqual([
      { key: 'k', via: 'a link', on: ['-a.png', '-b.png'] },
      { key: 'j', via: 'a link', on: ['-b.png'] },
      { key: 'm', via: 'a link' },
    ]);
  });

  it('says a key needs saved data when only the saved pass reached it', () => {
    const f = readFacts(
      offeredOf({
        offered: [
          { key: 'k', steps: [{ name: 'Player name' }], saved: true },
          { key: 'j', steps: [{ name: 'Add' }], saved: 'yes' },
        ],
      }).dir,
      undefined,
    );
    expect(f.offered).toEqual([
      { key: 'k', via: 'clicking Player name, with saved data' },
      { key: 'j', via: 'clicking Add' },
    ]);
  });

  it('survives an offered file that is not JSON, and one that is not an object', () => {
    const { dir } = folder();
    writeFileSync(path.join(dir, 'coverage/offered-0.json'), 'not json');
    expect(readFacts(dir, undefined).offered).toEqual([]);
    writeFileSync(path.join(dir, 'coverage/offered-0.json'), '5');
    expect(readFacts(dir, undefined).offered).toEqual([]);
    writeFileSync(path.join(dir, 'coverage/offered-0.json'), 'null');
    expect(readFacts(dir, undefined).offered).toEqual([]);
  });

  it('lists what was skipped or cut short once each, as text', () => {
    const f = readFacts(
      offeredOf({ offered: [], skipped: ['a', 'a', 5], capped: ['b', 'b'], failed: {} }).dir,
      undefined,
    );
    expect(f.skipped).toEqual(['a', '5']);
    expect(f.capped).toEqual(['b']);
  });

  it('keeps what the failed list says, as text, from every worker', () => {
    const { dir } = folder({ offered: { offered: [], failed: { '/a': 7 } } });
    writeFileSync(path.join(dir, 'coverage/offered-1.json'), JSON.stringify({ offered: [], failed: { '/b': 'x' } }));
    expect([...readFacts(dir, undefined).attempts]).toEqual([
      ['/a', '7'],
      ['/b', 'x'],
    ]);
  });

  it('ignores blank lines, and a picture that is not text', () => {
    const { dir } = folder({
      lines: [
        '',
        '   ',
        JSON.stringify({ name: 'n', path: '/', open: [], pngs: [5, 'a-snapshots/home.png'] }),
        JSON.stringify({ name: 'm', path: '/', open: [], pngs: 'x' }),
      ],
    });
    const shots = (readFacts(dir, undefined).sidecar as { shots: { png: string; hash?: string }[] }).shots;
    expect(shots.map((s) => s.png)).toEqual(['', 'a-snapshots/home.png']);
    expect(shots[0].hash).toBeUndefined();
    expect(shots[1].hash).toHaveLength(64);
  });

  it('treats an exceptions file that is not JSON as one of the wrong shape', () => {
    const { dir, exceptions } = folder();
    writeFileSync(exceptions, 'not json');
    expect(readFacts(dir, exceptions).exceptions).toEqual({ bad: true });
    writeFileSync(exceptions, '{"exceptions":{}}');
    expect(readFacts(dir, exceptions).exceptions).toEqual({ exceptions: {} });
  });

  it('reads a collected folder that keeps the sidecars where the checkout had them', () => {
    const { dir } = folder();
    mkdirSync(path.join(dir, 'visual-shots'));
    renameSync(path.join(dir, 'coverage'), path.join(dir, 'visual-shots/coverage'));
    renameSync(path.join(dir, 'a-snapshots'), path.join(dir, 'visual-shots/a-snapshots'));
    writeFileSync(path.join(dir, 'visual-shots/coverage/stray.png'), 'x');
    const f = readFacts(dir, undefined);
    expect(f.offered.map((o) => o.key)).toEqual(['/', '/ › dialog:Add']);
    expect(f.pngs.has('visual-shots/coverage/stray.png')).toBe(false);
    expect(f.pngs.has('visual-shots/a-snapshots/home.png')).toBe(true);
  });
});

describe('main, one more guard each', () => {
  it('does not take a report for a PR check because of a number', () => {
    const { dir } = folder();
    const out: string[] = [];
    main(
      ['report', dir, '5'],
      (s) => out.push(s),
      () => {
        throw new Error('asked GitHub');
      },
    );
    expect(out[0]).toContain('Visual coverage');
  });
});

describe('readFacts, what is not a string', () => {
  it('offers only keys that are text, from objects only', () => {
    const { dir } = folder({
      offered: { offered: [null, 3, { key: 4 }, { key: 'k' }], failed: {} },
    });
    expect(readFacts(dir, undefined).offered).toEqual([{ key: 'k', via: 'a link' }]);
  });

  it('puts a line that is a bare value among the problems', () => {
    const { dir } = folder({ lines: ['5', '"x"', 'true'] });
    expect((readFacts(dir, undefined).sidecar as { shots: unknown[] }).shots).toEqual(['5', '"x"', 'true']);
  });

  it('has no exceptions for a file that is not there', () => {
    const { dir, exceptions } = folder();
    expect(readFacts(dir, exceptions).exceptions).toBeUndefined();
    expect(readFacts(dir, undefined).exceptions).toBeUndefined();
  });

  it('reads the workers in order', () => {
    const { dir } = folder({ lines: [] });
    for (const w of ['9', '1', '5']) {
      writeFileSync(
        path.join(dir, `coverage/shots-${w}.jsonl`),
        `${JSON.stringify({ name: `w${w}`, path: '/', open: [], pngs: ['a-snapshots/home.png'] })}\n`,
      );
      writeFileSync(
        path.join(dir, `coverage/offered-${w}.json`),
        JSON.stringify({ offered: [{ key: `k${w}`, steps: [] }] }),
      );
    }
    const f = readFacts(dir, undefined);
    expect((f.sidecar as { shots: { name: string }[] }).shots.map((s) => s.name)).toEqual(['w1', 'w5', 'w9']);
    expect(f.offered.map((o) => o.key).filter((k) => k.startsWith('k'))).toEqual(['k1', 'k5', 'k9']);
  });
});

describe('fixtureReport', () => {
  const QUERY = 'query G { games { id name } }';
  const app = () => {
    const root = mkdtempSync(path.join(tmpdir(), 'cov-app-'));
    writeFileSync(path.join(root, 'codegen.ts'), "schema: './s.graphql'");
    writeFileSync(path.join(root, 's.graphql'), 'type Game { id: ID! name: String! } type Query { games: [Game!]! }');
    mkdirSync(path.join(root, 'node_modules'));
    symlinkSync(path.resolve('node_modules/graphql'), path.join(root, 'node_modules/graphql'));
    return root;
  };
  const withAnswers = (answers: unknown[]) => {
    const dir = mkdtempSync(path.join(tmpdir(), 'cov-ans-'));
    mkdirSync(path.join(dir, 'coverage'));
    writeFileSync(path.join(dir, 'coverage/answers-0.json'), JSON.stringify({ answers }));
    writeFileSync(path.join(dir, 'coverage/answers-1.json'), 'not json');
    writeFileSync(path.join(dir, 'coverage/answers-2.json'), JSON.stringify({ answers: 'x' }));
    return dir;
  };
  const run = async (dir: string, root: string) => {
    const lines: string[] = [];
    process.env.APP_ROOT = root;
    try {
      return { code: await fixtureReport(dir, (l) => lines.push(l)), lines };
    } finally {
      delete process.env.APP_ROOT;
    }
  };

  it('fails on a selected field no answer fills, and passes when every one is filled', async () => {
    const empty = await run(withAnswers([{ query: QUERY, data: { games: [{ id: '1', name: '' }] } }]), app());
    expect(empty.code).toBe(1);
    expect(empty.lines).toEqual([
      '  ✗ fixture: Game.name is selected by the app and empty in every answer: give a fixture row a value for it',
    ]);
    const full = await run(withAnswers([{ query: QUERY, data: { games: [{ id: '1', name: 'a' }] } }]), app());
    expect(full).toEqual({ code: 0, lines: [] });
  });

  it('prints why it skips, with answers or without', async () => {
    const root = mkdtempSync(path.join(tmpdir(), 'cov-bare-'));
    const skipped = await run(withAnswers([{ query: QUERY, data: {} }]), root);
    expect(skipped).toEqual({
      code: 0,
      lines: ['fixture check skipped: the app has no codegen.ts'],
    });
    expect(await run(mkdtempSync(path.join(tmpdir(), 'cov-none-')), root)).toEqual({
      code: 0,
      lines: ['fixture check skipped: no GraphQL answers were recorded'],
    });
  });
});

describe('run', () => {
  const clean = () => {
    const { dir, exceptions } = folder({
      offered: { offered: [{ key: '/ › dialog:Add', steps: [] }], failed: { '/ › dialog:Add': 'no' } },
      exceptions: { exceptions: { '/ › dialog:Add': 'the browser prompt' } },
    });
    return { dir, args: ['report', dir, '--exceptions', exceptions] };
  };
  const withApp = async (fn: () => Promise<void>, graphqlApp: boolean) => {
    const root = mkdtempSync(path.join(tmpdir(), 'cov-run-app-'));
    if (graphqlApp) {
      writeFileSync(path.join(root, 'codegen.ts'), "schema: './s.graphql'");
      writeFileSync(path.join(root, 's.graphql'), 'type Game { id: ID! } type Query { games: [Game!]! }');
      mkdirSync(path.join(root, 'node_modules'));
      symlinkSync(path.resolve('node_modules/graphql'), path.join(root, 'node_modules/graphql'));
    }
    process.env.APP_ROOT = root;
    try {
      await fn();
    } finally {
      delete process.env.APP_ROOT;
    }
  };

  it('prints the usage and fails for a command it does not know, or a report with no folder', async () => {
    for (const argv of [['nope'], ['report']]) {
      const lines: string[] = [];
      expect(await runCli(argv, (l) => lines.push(l))).toBe(2);
      expect(lines).toHaveLength(1);
    }
  });

  it('runs the fixture check after a clean report, and fails when it finds something', async () => {
    const { dir, args } = clean();
    mkdirSync(path.join(dir, 'coverage'), { recursive: true });
    const answers = { answers: [{ query: 'query { games { id } }', data: { games: [{ id: '' }] } }] };
    writeFileSync(path.join(dir, 'coverage/answers-0.json'), JSON.stringify(answers));
    await withApp(async () => {
      const lines: string[] = [];
      expect(await runCli(args, (l) => lines.push(l))).toBe(1);
      expect(lines.at(-1)).toMatch(/^ {2}✗ fixture: Game\.id/);
    }, true);
  });

  it('reads the answers from where a collected folder keeps its sidecars', async () => {
    const { dir, args } = clean();
    mkdirSync(path.join(dir, 'visual-shots/coverage'), { recursive: true });
    const answers = { answers: [{ query: 'query { games { id } }', data: { games: [{ id: '' }] } }] };
    writeFileSync(path.join(dir, 'visual-shots/coverage/answers-0.json'), JSON.stringify(answers));
    await withApp(async () => {
      const lines: string[] = [];
      expect(await runCli(args, (l) => lines.push(l))).toBe(1);
      expect(lines.at(-1)).toMatch(/^ {2}✗ fixture: Game\.id/);
    }, true);
  });

  it('passes a clean report with a clean fixture, and takes answers that are no list as none', async () => {
    const { dir, args } = clean();
    mkdirSync(path.join(dir, 'coverage'), { recursive: true });
    writeFileSync(path.join(dir, 'coverage/answers-0.json'), JSON.stringify({ answers: 'xyz' }));
    await withApp(async () => {
      const lines: string[] = [];
      expect(await runCli(args, (l) => lines.push(l))).toBe(0);
      expect(lines.at(-1)).toBe('fixture check skipped: no GraphQL answers were recorded');
    }, true);
  });
});
