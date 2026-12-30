import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { quickPng } from '../../lib/test-pixels.ts';
import { PIXELS } from '../../lib/pixels.ts';
import type { capture } from './capture.ts';
import { checkCount } from './rules.ts';
import { addressOf, fitPng, lintState } from './state.ts';
import type { Item, Screen } from './types.ts';

const item = (id = 'a', over: Partial<Item> = {}): Item => ({
  id,
  key: id,
  label: id,
  kind: 'control',
  box: { x: 0, y: 0, w: 100, h: 50 },
  ...over,
});
const dir = () => mkdtempSync(path.join(tmpdir(), 'state-'));

/** A picture of `w` by `h` CSS pixels at 4x, every pixel its own colour so a cut shows. */
const picture = (w: number, h: number, unique = true) => {
  const data = new Uint8Array(w * 4 * h * 4 * 4);
  for (let i = 0; i < data.length; i += 4) {
    const p = i / 4;
    // few colours when the picture goes through the blank check, which spreads its colour counts
    data.set(unique ? [p & 255, (p >> 8) & 255, (p >> 16) & 255, 255] : [(p % 5) * 40, (p % 3) * 80, 9, 255], i);
  }
  return quickPng({ width: w * 4, height: h * 4, data });
};

type Call = unknown[];
type Shot = { screen: Screen; png: Buffer; shown?: Buffer };

/** A capture's third argument. */
const optionsOf = (args: unknown[]) => (args[2] ?? {}) as NonNullable<Parameters<typeof capture>[2]>;

/** A capture that records its arguments and answers by the address: build, mock or main. */
function recorder(answer: (url: string) => Shot) {
  const calls: Call[] = [];
  const grab = ((...args: unknown[]) => {
    // the harder conditions are measured again with a condition as the last argument: not asked of these
    if (optionsOf(args).condition === undefined) calls.push(args);
    return Promise.resolve(answer(String(args[0])));
  }) as unknown as typeof capture;
  return { calls, grab };
}
const flat = (n = 1): Shot => ({
  screen: { width: 402, height: 300, items: Array.from({ length: n }, (_, i) => item(`i${i}`)) },
  png: Buffer.from('x'),
});

describe('addressOf', () => {
  it('keeps an address with a scheme, and turns anything else into a file address', () => {
    expect(addressOf('http://x/y')).toBe('http://x/y');
    expect(addressOf('file:///a/b.html')).toBe('file:///a/b.html');
    expect(addressOf('dir/a:b.html')).toMatch(/^file:\/\/\/.*dir\/a:b\.html$/);
  });
});

describe('fitPng', () => {
  it('keeps the top-left pixels, row by row', () => {
    const src = picture(10, 6);
    const full = PIXELS.read(src);
    const cut = PIXELS.read(fitPng(src, 4, 3));
    expect([cut.width, cut.height]).toEqual([16, 12]);
    for (const [x, y] of [
      [0, 0],
      [15, 0],
      [0, 11],
      [15, 11],
      [3, 7],
    ]) {
      const a = (y * cut.width + x) * 4;
      const b = (y * full.width + x) * 4;
      expect([...cut.data.subarray(a, a + 4)]).toEqual([...full.data.subarray(b, b + 4)]);
    }
  });
});

describe('lintState', () => {
  it('takes a state name of letters, digits, - and _ only', async () => {
    await expect(lintState({ name: 'ok!', out: dir(), url: 'b' }, recorder(() => flat()).grab)).rejects.toThrow(
      'a state name is',
    );
    await expect(lintState({ name: 'a b', out: dir(), url: 'b' }, recorder(() => flat()).grab)).rejects.toThrow();
    await expect(lintState({ name: 'a-b_9', out: dir(), url: 'b' }, recorder(() => flat()).grab)).resolves.toBeTruthy();
  });

  it('hands the capture its arguments: build, mock and main each as asked', async () => {
    const r = recorder(() => flat());
    await lintState(
      {
        name: 's',
        out: dir(),
        url: 'http://build/',
        mock: 'http://mock/',
        main: 'http://main/',
        width: 400,
        height: 800,
        mockWidth: 300,
        mockHeight: 600,
        scope: '#a',
        mockScope: '#b',
        feature: ['.f'],
        mainFeature: ['.g'],
        steps: [{ click: 'one' }],
        mockSteps: [{ click: 'two' }],
        mainSteps: [{ click: 'three' }],
      },
      r.grab,
    );
    expect(r.calls).toEqual([
      [
        'http://build/',
        [{ click: 'one' }],
        { width: 400, height: 800, scope: '#a', band: false, feature: ['.f'], keep: true },
      ],
      ['http://mock/', [{ click: 'two' }], { width: 300, height: 600, scope: '#b', band: false, feature: ['.f'] }],
      [
        'http://main/',
        [{ click: 'three' }],
        { width: 400, height: 800, scope: '#a', band: false, feature: ['.g'], keep: true },
      ],
    ]);
  });

  it('defaults: no steps, the mock as wide as the build, main with the build steps, a mock scope the build scope', async () => {
    const r = recorder(() => flat());
    await lintState(
      {
        name: 's',
        out: dir(),
        url: 'http://build/',
        mock: 'http://mock/',
        main: 'http://main/',
        width: 400,
        height: 800,
        scope: '#a',
      },
      r.grab,
    );
    expect(r.calls).toEqual([
      ['http://build/', [], { width: 400, height: 800, scope: '#a', band: false, feature: undefined, keep: true }],
      ['http://mock/', [], { width: 400, height: 800, scope: '#a', band: false, feature: undefined }],
      ['http://main/', [], { width: 400, height: 800, scope: '#a', band: false, feature: undefined, keep: true }],
    ]);
    const s = recorder(() => flat());
    await lintState(
      {
        name: 's',
        out: dir(),
        url: 'http://b/',
        mock: 'http://m/',
        main: 'http://k/',
        steps: [{ click: 'q' }],
      },
      s.grab,
    );
    expect(s.calls[2][1]).toEqual([{ click: 'q' }]);
  });

  it('captures no mock and no main unless named, and no main without a mock', async () => {
    const a = recorder(() => flat());
    await lintState({ name: 's', out: dir(), url: 'http://b/', main: 'http://k/' }, a.grab);
    expect(a.calls).toHaveLength(1);
  });

  it('marks drift only when asked, and counts every check of the build and the mock', async () => {
    const out = dir();
    const r = recorder(() => flat(3));
    const plain = await lintState({ name: 's', out, url: 'http://b/' }, r.grab);
    expect('drift' in plain).toBe(false);
    expect(plain.findings).toEqual([]);
    expect(plain.checked).toBe(checkCount(flat(3).screen));
    const both = await lintState(
      { name: 's', out, url: 'http://b/', mock: 'http://m/', main: 'http://k/', drift: true },
      r.grab,
    );
    expect(both.drift).toBe(true);
    expect(both.checked).toBe(2 * checkCount(flat(3).screen) + 3 * 4);
  });

  describe('a mock beside a build of 100 by 10', () => {
    const shot = (w: number, h: number): Shot => ({
      screen: { width: w, height: h, items: [item()] },
      png: picture(w, h, false),
    });
    const at = (mockW: number) =>
      lintState(
        { name: 's', out: dir(), url: 'http://b/', mock: 'http://m/' },
        recorder((u) => (u === 'http://m/' ? shot(mockW, 10) : shot(100, 10))).grab,
      );
    it('is taken at 60% of its area', async () => {
      await expect(at(60)).resolves.toBeTruthy();
    });
    it('is refused under that', async () => {
      await expect(at(59)).rejects.toThrow('smaller than the build');
    });
  });

  it('names an empty main', async () => {
    const r = recorder((u) =>
      u === 'http://k/' ? { screen: { width: 402, height: 300, items: [] }, png: Buffer.from('x') } : flat(),
    );
    await expect(
      lintState({ name: 's', out: dir(), url: 'http://b/', mock: 'http://m/', main: 'http://k/' }, r.grab),
    ).rejects.toThrow('nothing was measured in main');
  });

  describe('when the build and the mock differ in size', () => {
    const sized = (w: number, h: number): Shot => ({
      screen: { width: w, height: h, items: [item()] },
      png: picture(w, h, false),
    });
    const run = async (build: [number, number], mock: [number, number]) => {
      const out = dir();
      const r = recorder((u) => (u === 'http://m/' ? sized(...mock) : sized(...build)));
      const res = await lintState(
        { name: 's', out, url: 'http://b/', mock: 'http://m/', main: 'http://k/', scope: '#x' },
        r.grab,
      );
      const size = (f: string) => {
        const i = PIXELS.read(readFileSync(path.join(out, f)));
        return [i.width / 4, i.height / 4];
      };
      return {
        res,
        build: size('s-lint-build.png'),
        mock: size('s-lint-mock.png'),
      };
    };
    it('cuts both to the part they share', async () => {
      const a = await run([25, 20], [15, 22]);
      expect([a.build, a.mock]).toEqual([
        [15, 20],
        [15, 20],
      ]);
      expect([a.res.build.width, a.res.build.height, a.res.mock!.width, a.res.mock!.height]).toEqual([15, 20, 15, 20]);
      expect([a.res.main!.width, a.res.main!.height]).toEqual([15, 20]);
    });
    type Size = [number, number];
    it.each<[string, Size, Size, Size]>([
      ['the mock is wider and the build taller', [15, 22], [25, 20], [15, 20]],
      ['only the build is wider', [25, 20], [15, 20], [15, 20]],
      ['only the mock is wider', [15, 20], [25, 20], [15, 20]],
      ['only the build is taller', [25, 20], [25, 13], [25, 13]],
      ['only the mock is taller', [25, 13], [25, 20], [25, 13]],
    ])('cuts them where %s', async (_, build, mock, shared) => {
      const got = await run(build, mock);
      expect([got.build, got.mock]).toEqual([shared, shared]);
    });
    it('writes the build picture the lint showed, not the screenshot, when it has one', async () => {
      const out = dir();
      const shown = picture(15, 20, false);
      const r = recorder((u) => ({
        ...sized(25, 20),
        shown: u === 'http://m/' ? undefined : shown,
      }));
      await lintState({ name: 's', out, url: 'http://b/', mock: 'http://m/', scope: '#x' }, r.grab);
      const build = PIXELS.read(readFileSync(path.join(out, 's-lint-build.png')));
      expect(build.width).toBe(60);
    });
    it('writes the mock picture the lint showed, not the screenshot, when it has one', async () => {
      const out = dir();
      const shownMock = picture(25, 20, false);
      const r2 = recorder((u) => ({
        ...sized(15, 20),
        shown: u === 'http://m/' ? shownMock : undefined,
        screen: { width: u === 'http://m/' ? 25 : 15, height: 20, items: [item()] },
      }));
      await lintState({ name: 's', out, url: 'http://b/', mock: 'http://m/', scope: '#x' }, r2.grab);
      const mock = PIXELS.read(readFileSync(path.join(out, 's-lint-mock.png')));
      expect(mock.width).toBe(60);
    });
  });
});

describe('lintState under the harder conditions', () => {
  it('measures the build and the mock again under each condition, a 320px screen at that width', async () => {
    const seen: [string, number | undefined, string][] = [];
    const grab = ((...a: unknown[]) => {
      const { condition, width } = optionsOf(a);
      if (condition !== undefined) seen.push([String(a[0]), width, condition]);
      return Promise.resolve(flat());
    }) as unknown as typeof capture;
    const res = await lintState(
      { name: 's', out: dir(), url: 'http://b/', mock: 'http://m/', width: 1470, height: 900 },
      grab,
    );
    expect(seen.map(([, w, c]) => `${c} ${String(w)}`).sort()).toEqual([
      'a 320px screen 320',
      'a 320px screen 320',
      'a long name 1470',
      'a long name 1470',
      'text at 200% 1470',
      'text at 200% 1470',
      'text spacing (WCAG 1.4.12) 1470',
      'text spacing (WCAG 1.4.12) 1470',
      'text twice as long 1470',
      'text twice as long 1470',
    ]);
    expect(seen.filter(([u]) => u === 'http://m/')).toHaveLength(5);
    expect(res.stress?.map((s) => [s.condition, !!s.mock])).toEqual([
      ['text at 200%', true],
      ['text spacing (WCAG 1.4.12)', true],
      ['text twice as long', true],
      ['a long name', true],
      ['a 320px screen', true],
    ]);
  });

  it("takes the conditions already measured (a test's live page) in place of capturing them again", async () => {
    const conditions: unknown[] = [];
    const grab = ((...a: unknown[]) => {
      if (optionsOf(a).condition !== undefined) conditions.push(optionsOf(a).condition);
      return Promise.resolve(flat());
    }) as unknown as typeof capture;
    const stress = [{ condition: 'a 320px screen', build: { width: 320, height: 600, items: [] } }];
    const res = await lintState({ name: 's', out: dir(), url: 'http://b/', stress }, grab);
    expect(conditions).toEqual([]);
    expect(res.stress).toBe(stress);
  });

  it('asks for no band and no kept pictures, takes the steps as given, and a mock scope of its own', async () => {
    const calls: unknown[][] = [];
    const grab = ((...a: unknown[]) => {
      if (optionsOf(a).condition !== undefined) calls.push(a);
      return Promise.resolve(flat());
    }) as unknown as typeof capture;
    await lintState({ name: 's', out: dir(), url: 'http://b/', mock: 'http://m/', scope: '.build' }, grab);
    // no steps given: an empty list, not nothing; the mock falls back to the build's scope
    expect(calls.every((a) => Array.isArray(a[1]) && a[1].length === 0)).toBe(true);
    expect(calls.every((a) => optionsOf(a).band === false && optionsOf(a).keep === false)).toBe(true);
    expect(calls.filter((a) => a[0] === 'http://m/').every((a) => optionsOf(a).scope === '.build')).toBe(true);
    calls.length = 0;
    await lintState(
      {
        name: 's',
        out: dir(),
        url: 'http://b/',
        mock: 'http://m/',
        scope: '.build',
        mockScope: '.mock',
      },
      grab,
    );
    expect(calls.filter((a) => a[0] === 'http://m/').every((a) => optionsOf(a).scope === '.mock')).toBe(true);
    expect(calls.filter((a) => a[0] === 'http://b/').every((a) => optionsOf(a).scope === '.build')).toBe(true);
  });

  it('has no mock side when the state has no mock', async () => {
    const res = await lintState({ name: 's', out: dir(), url: 'http://b/' }, () => Promise.resolve(flat()));
    expect(res.stress?.every((s) => s.mock === undefined)).toBe(true);
  });
});
