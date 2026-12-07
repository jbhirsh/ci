import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { PIXELS } from '../../lib/pixels.ts';
import { testPng } from '../../lib/test-pixels.ts';
import { align, BAND, share } from './align.ts';
import { crossCheck, entriesOf, failures, MAX_GAP } from './check.ts';
import { report, run } from './cli.ts';
import type { Entry } from './check.ts';

const img = (w: number, h: number, black = 0) => PIXELS.read(testPng(w, h, black));
const box = (name: string, y: number, h: number, status: Entry['status'] = 'match'): Entry => ({
  name,
  y,
  h,
  status,
  ...(status === 'match' ? {} : { reason: 'on purpose' }),
});

describe('align', () => {
  it('finds nothing between identical screens', () => {
    const a = align(img(20, 100), img(20, 100), PIXELS);
    expect(a.rows.every((n) => n === 0)).toBe(true);
    expect(a.height).toBe(100);
  });

  it('counts the padding under a shorter image as different', () => {
    const a = align(img(20, 60), img(20, 100), PIXELS);
    expect(a.rows.slice(0, 60).every((n) => n === 0)).toBe(true);
    expect(a.rows.slice(60).every((n) => n === 20)).toBe(true);
  });

  it('puts the difference in the row it is in', () => {
    // 20 wide: the first 40 pixels are rows 0 and 1
    const a = align(img(20, 10), img(20, 10, 40), PIXELS);
    expect(a.rows.slice(0, 3)).toEqual([20, 20, 0]);
  });

  it('refuses two widths', () => {
    expect(() => align(img(20, 10), img(24, 10), PIXELS)).toThrow(/20px wide and the build 24px/);
  });

  it('has a sheet three screens wide', () => {
    expect(align(img(20, 10), img(20, 10), PIXELS).sheet.width).toBe(20 * 3 + 16);
  });

  it('reads a share inside the rows', () => {
    expect(share([0, 10, 0], 10, 0, 3)).toBeCloseTo(1 / 3);
    expect(share([0, 10, 0], 10, 5, 3)).toBe(0);
  });
});

describe('failures', () => {
  const same = align(img(20, 100), img(20, 100), PIXELS);

  it('passes a clean pair with its elements listed', () => {
    expect(failures(same, [box('header', 0, 40), box('list', 40, 60)])).toEqual([]);
  });

  it('fails the 608 against 837 case, even with a deviation that says why', () => {
    const tall = align(img(20, 608), img(20, 837), PIXELS);
    const out = failures(tall, [
      box('everything', 0, 608, 'deviation'),
      box('rest', 608, 229, 'deviation'),
    ]);
    expect(out[0]).toMatch(/mock 608px, build 837px \(229px apart/);
  });

  it('lets a gap of exactly the most pass the height rule', () => {
    const near = align(img(20, 100), img(20, 100 + MAX_GAP), PIXELS);
    expect(failures(near, [box('all', 0, 100 + MAX_GAP, 'deviation')]).join()).not.toMatch(
      /height/,
    );
  });

  it('fails an empty checklist, a box off the screen and a deviation with no reason', () => {
    expect(failures(same, [])[0]).toMatch(/checklist is empty/);
    expect(failures(same, [box('x', 90, 40)]).join()).toMatch(/outside the 100px screen/);
    expect(
      failures(same, [{ name: 'x', y: 0, h: 10, status: 'extra', reason: ' ' }]).join(),
    ).toMatch(/extra with no reason/);
  });

  it('fails a control that moved: marked match, but its own box differs', () => {
    const moved = align(img(20, 100), img(20, 100, 200), PIXELS);
    const out = failures(moved, [box('header', 0, 50), box('list', 50, 50)]).join();
    expect(out).toMatch(/"header" is marked match but differs/);
  });

  it('fails a band that differs where no element is listed', () => {
    const moved = align(img(20, 200), img(20, 200, 20 * BAND * 2), PIXELS);
    expect(failures(moved, [box('list', 150, 50)]).join()).toMatch(
      /unexplained difference at y 0-48/,
    );
  });

  it("doesn't let a 1px box explain the rest of its band", () => {
    const moved = align(img(20, 100), img(20, 100, 20 * 30), PIXELS);
    expect(failures(moved, [box('line', 0, 1), box('rest', 40, 60)]).join()).toMatch(
      /unexplained difference at y 0-48/,
    );
  });

  it('lets a difference stand where a deviation explains it', () => {
    const moved = align(img(20, 100), img(20, 100, 40), PIXELS);
    expect(failures(moved, [box('title', 0, 10, 'deviation'), box('rest', 10, 90)])).toEqual([]);
  });

  it('fails deviations that cover too much of the screen', () => {
    expect(failures(same, [box('all', 0, 100, 'deviation')]).join()).toMatch(/cover 100%/);
  });
});

describe('crossCheck', () => {
  it('passes two lists of the same elements, worded differently', () => {
    expect(crossCheck([box('Title', 0, 40)], [box('heading', 2, 38)])).toEqual([]);
  });

  it('names an element only one list has', () => {
    const out = crossCheck([box('a', 0, 40)], [box('a', 0, 40), box('old form', 100, 80)]);
    expect(out).toEqual([
      `the reviewer lists "old form" at y 100-180, which the author's checklist lacks`,
    ]);
    expect(crossCheck([box('a', 0, 40), box('b', 50, 20)], [box('a', 0, 40)])[0]).toMatch(
      /author lists "b"/,
    );
  });
});

describe('entriesOf', () => {
  it('reads a good list and names a bad element', () => {
    expect(entriesOf([box('a', 0, 5)], 'x')).toHaveLength(1);
    expect(() => entriesOf([{ name: 'a' }], 'x')).toThrow(/x: element 1 needs/);
    expect(() => entriesOf({}, 'x')).toThrow(/expected a list/);
  });
});

describe('padding never throws', () => {
  it('on any two heights', () => {
    fc.assert(
      fc.property(fc.integer({ min: 1, max: 40 }), fc.integer({ min: 1, max: 40 }), (a, b) => {
        const out = align(img(8, a), img(8, b), PIXELS);
        expect(out.rows).toHaveLength(Math.max(a, b));
      }),
    );
  });
});

/** A lint result whose build has one icon off the middle of its row (a finding), marked or not. */
const lintResult = (mark: 'fix' | 'deliberate' | 'none', over: Record<string, unknown> = {}) => {
  const row = { id: 'row', label: 'row', kind: 'box', box: { x: 0, y: 0, w: 100, h: 80 } };
  const icon = {
    id: 'icon',
    label: 'icon',
    kind: 'icon',
    container: 'row',
    centres: { x: false, y: true },
    box: { x: 0, y: 30, w: 20, h: 20 },
    ink: { x: 0, y: mark === 'none' ? 30 : 36, w: 20, h: 20 },
    ...(mark === 'deliberate' ? { ok: [{ rule: 'centred', reason: 'optical' }] } : {}),
  };
  const screen = { width: 402, height: 100, items: [row, icon] };
  return {
    name: 'normal',
    findings: [] as unknown[],
    checked: 10,
    build: screen,
    mock: { ...screen, items: [row] },
    buildFile: 'b.png',
    mockFile: 'm.png',
    ...over,
  };
};

describe('run', () => {
  const setup = (
    mockH: number,
    buildH: number,
    checklist: Entry[],
    reviewer: Entry[] | null = checklist,
    lint: ReturnType<typeof lintResult> = lintResult('none'),
  ) => {
    const dir = mkdtempSync(path.join(tmpdir(), 'mock-check-'));
    writeFileSync(path.join(dir, 'm.png'), testPng(20, mockH));
    writeFileSync(path.join(dir, 'b.png'), testPng(20, buildH));
    writeFileSync(path.join(dir, 'c.json'), JSON.stringify(checklist));
    writeFileSync(path.join(dir, 'r.json'), JSON.stringify(reviewer ?? []));
    writeFileSync(path.join(dir, 'l.json'), JSON.stringify(lint));
    const file = path.join(dir, 'pairs.json');
    const spec = {
      states: ['normal'],
      pairs: [
        {
          state: 'normal',
          mock: 'm.png',
          build: 'b.png',
          checklist: 'c.json',
          lint: 'l.json',
          ...(reviewer ? { reviewer: 'r.json' } : {}),
        },
      ],
    };
    writeFileSync(file, JSON.stringify(spec));
    return { dir, file, spec, out: path.join(dir, 'out') };
  };
  const rewrite = (file: string, spec: object) => writeFileSync(file, JSON.stringify(spec));

  it('passes, writes the sheet and result, and prints a hash', () => {
    const { file, out } = setup(100, 100, [box('all', 0, 100)]);
    const result = run(file, out, PIXELS);
    expect(result.ok).toBe(true);
    expect(JSON.parse(readFileSync(path.join(out, 'result.json'), 'utf8')).hash).toBe(result.hash);
    expect(readFileSync(path.join(out, 'normal-compare.png')).length).toBeGreaterThan(0);
    expect(report(result)).toBe(`PASS compare ${result.hash}`);
    expect(result.hash).toMatch(/^[0-9a-f]{12}$/);
  });

  it('fails a pair whose layout lint has a finding nobody marked as an exception', () => {
    const { file, out } = setup(100, 100, [box('all', 0, 100)], undefined, lintResult('fix'));
    const result = run(file, out, PIXELS);
    expect(result.ok).toBe(false);
    expect(report(result)).toMatch(/layout lint: icon sits far too low in row \(centred\)/);
  });

  it('passes a deliberate finding, and the lint file is in the hash', () => {
    const clean = setup(100, 100, [box('all', 0, 100)]);
    const marked = setup(100, 100, [box('all', 0, 100)], undefined, lintResult('deliberate'));
    const a = run(clean.file, clean.out, PIXELS);
    const b = run(marked.file, marked.out, PIXELS);
    expect(b.ok).toBe(true);
    expect(b.hash).not.toBe(a.hash);
  });

  it("ignores a result file's own severity: only a mark in the measured screens is an exception", () => {
    const tampered = {
      ...lintResult('fix'),
      findings: [
        { rule: 'centred', severity: 'deliberate', item: 'icon', title: 't', measured: 'm' },
      ],
    };
    const { file, out } = setup(100, 100, [box('all', 0, 100)], undefined, tampered);
    expect(run(file, out, PIXELS).ok).toBe(false);
  });

  it('fails a lint run for another state, or one that never had a mock', () => {
    const wrong = setup(
      100,
      100,
      [box('all', 0, 100)],
      undefined,
      lintResult('none', { name: 'empty' }),
    );
    expect(report(run(wrong.file, wrong.out, PIXELS))).toMatch(
      /lint result is for "empty", not "normal"/,
    );
    const noMock = setup(
      100,
      100,
      [box('all', 0, 100)],
      undefined,
      lintResult('none', { mock: undefined }),
    );
    expect(report(run(noMock.file, noMock.out, PIXELS))).toMatch(/ran without --mock/);
  });

  it('hashes the checklists too, so editing one changes it', () => {
    const one = setup(100, 100, [box('all', 0, 100)]);
    const two = setup(100, 100, [box('everything', 0, 100)]);
    expect(run(one.file, one.out, PIXELS).hash).not.toBe(run(two.file, two.out, PIXELS).hash);
  });

  it('fails with the gap named, and no hash anywhere', () => {
    const { file, out } = setup(608, 837, [box('all', 0, 837, 'deviation')]);
    const result = run(file, out, PIXELS);
    expect(report(result)).toMatch(/FAIL normal: height differs: mock 608px, build 837px/);
    expect(report(result)).not.toMatch(/PASS/);
    expect(result.hash).toBe('');
  });

  it('fails a pair with no reviewer, so the author alone gets no hash', () => {
    const { file, out } = setup(100, 100, [box('all', 0, 100)], null);
    const result = run(file, out, PIXELS);
    expect(result.ok).toBe(false);
    expect(report(result)).toMatch(/no reviewer's checklist/);
  });

  it('fails a state of the plan that has no pair, and prints deviations in full', () => {
    const { file, out, spec } = setup(100, 100, [
      box('all', 0, 100),
      box('extra form', 0, 5, 'extra'),
    ]);
    rewrite(file, { ...spec, states: ['normal', 'empty'] });
    const text = report(run(file, out, PIXELS));
    expect(text).toMatch(/FAIL empty: no mock-and-build pair/);
    expect(text).toMatch(/deviation normal: extra form \(extra, y 0-5\): on purpose/);
  });

  it("holds the reviewer's list to the author's, and labels the reviewer's own failures", () => {
    const { dir, file, out } = setup(100, 100, [box('top', 0, 50)], [box('heading', 0, 50)]);
    expect(run(file, out, PIXELS).ok).toBe(true);
    writeFileSync(
      path.join(dir, 'r.json'),
      JSON.stringify([box('heading', 0, 50), box('old form', 60, 40)]),
    );
    expect(report(run(file, out, PIXELS))).toMatch(/reviewer lists "old form"/);
    writeFileSync(
      path.join(dir, 'r.json'),
      JSON.stringify([{ name: 'x', y: 0, h: 5, status: 'extra' }]),
    );
    expect(report(run(file, out, PIXELS))).toMatch(
      /reviewer's checklist: "x" is a extra with no reason/,
    );
  });

  it('refuses a file with no states, no pairs, a bad or repeated state, or a state not in the plan', () => {
    const { file, out, spec } = setup(100, 100, [box('all', 0, 100)]);
    const pair = spec.pairs[0];
    const bad = (s: object, message: RegExp) => {
      rewrite(file, s);
      expect(() => run(file, out, PIXELS)).toThrow(message);
    };
    bad({ pairs: spec.pairs }, /"states" must list/);
    bad({ states: [], pairs: spec.pairs }, /"states" must list/);
    bad({ states: ['normal', 5], pairs: spec.pairs }, /"states" must list/);
    bad(
      { states: ['bad state!'], pairs: [{ ...pair, state: 'bad state!' }] },
      /state "bad state!" is letters/,
    );
    bad({ states: ['ok!'], pairs: [{ ...pair, state: 'ok!' }] }, /state "ok!" is letters/);
    bad({ states: ['normal'], pairs: [] }, /at least one state/);
    bad({ states: ['../x'], pairs: [{ ...pair, state: '../x' }] }, /state "..\/x" is letters/);
    bad({ states: ['normal'], pairs: [pair, pair] }, /listed twice/);
    bad({ states: ['empty'], pairs: [pair] }, /not in "states"/);
    bad({ states: ['normal'], pairs: [{ ...pair, lint: undefined }] }, /every pair needs "lint"/);
    bad({ states: ['normal'], pairs: [null] }, /every pair needs "state"/);
    bad({ states: ['normal'], pairs: [{ ...pair, reviewer: 3 }] }, /"reviewer" is a file name/);
  });

  it('fails the run when a state has no pair even though every pair passes', () => {
    const { file, out, spec } = setup(100, 100, [box('all', 0, 100)]);
    rewrite(file, { ...spec, states: ['normal', 'empty'] });
    const result = run(file, out, PIXELS);
    expect(result.ok).toBe(false);
    expect(result.hash).toBe('');
    expect(result.missing).toEqual(['empty']);
  });

  it('fails the run when any one pair fails, not only when all do', () => {
    const { dir, file, spec, out } = setup(100, 100, [box('all', 0, 100)]);
    writeFileSync(path.join(dir, 'm2.png'), testPng(20, 100));
    writeFileSync(path.join(dir, 'b2.png'), testPng(20, 150));
    rewrite(file, {
      states: ['normal', 'second'],
      pairs: [
        spec.pairs[0],
        { ...spec.pairs[0], state: 'second', mock: 'm2.png', build: 'b2.png' },
      ],
    });
    writeFileSync(path.join(dir, 'l.json'), JSON.stringify(lintResult('none')));
    const result = run(file, out, PIXELS);
    expect(result.ok).toBe(false);
    expect(result.pairs.map((p) => p.failures.length > 0)).toEqual([false, true]);
  });

  it('hashes everything the pair is judged on, so changing any one changes the hash', () => {
    const base = () => setup(100, 100, [box('all', 0, 100)]);
    const hashOf = (f: (x: ReturnType<typeof base>) => void) => {
      const x = base();
      f(x);
      return run(x.file, x.out, PIXELS).hash;
    };
    const plain = hashOf(() => {});
    expect(plain).toMatch(/^[0-9a-f]{12}$/);
    const changed = [
      // the mock's picture and the build's, each by one shade
      hashOf((x) => writeFileSync(path.join(x.dir, 'm.png'), testPng(20, 100, 1))),
      hashOf((x) => writeFileSync(path.join(x.dir, 'b.png'), testPng(20, 100, 1))),
      // the reviewer's checklist, written another way round
      hashOf((x) =>
        writeFileSync(path.join(x.dir, 'r.json'), JSON.stringify([box('all', 0, 100)], null, 1)),
      ),
      // the states of the plan, and the state's name
      hashOf((x) => {
        const s = { ...x.spec, states: ['normal', 'normal2'] };
        writeFileSync(x.file, JSON.stringify({ ...s, pairs: x.spec.pairs }));
      }),
    ];
    for (const h of changed) expect(h).not.toBe(plain);
    expect(new Set(changed).size).toBe(changed.length);
  });

  it('reads an absolute path as it is', () => {
    const { dir, file, spec, out } = setup(100, 100, [box('all', 0, 100)]);
    rewrite(file, { ...spec, pairs: [{ ...spec.pairs[0], mock: path.join(dir, 'm.png') }] });
    expect(run(file, out, PIXELS).ok).toBe(true);
  });
});
