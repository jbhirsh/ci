// @vitest-environment node
// visual-run.ts: a visual test's screen frozen to one file and linted, with fake page and lint. The
// real browser is in measure.integration.test.ts.
import { existsSync, mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import type { Finding } from './types.ts';
import {
  FROZEN,
  frozenPage,
  lintVisualState,
  RESCROLLED,
  MARK_UNSTUCK,
  stateName,
  type VisualPage,
} from './visual-run.ts';

const finding = (over: Partial<Finding> = {}): Finding => ({
  rule: 'tap-area',
  severity: 'fix',
  item: 'i1',
  title: '"Save" is too small to tap easily',
  measured: 'tap area 30 by 30px (at least 44)',
  ...over,
});

/** A page whose scripts answer as a test's page would: the frozen page, pictures put in, its theme. */
const fakePage = (
  o: {
    foreign?: { n: number; src: string }[];
    dark?: boolean;
    size?: { width: number; height: number } | null;
  } = {},
) => {
  const scripts: string[] = [];
  const page: VisualPage = {
    evaluate: <T>(script: string) => {
      scripts.push(script);
      if (script === MARK_UNSTUCK) return Promise.resolve(undefined as T);
      if (script === FROZEN)
        return Promise.resolve({ html: '<!doctype html><p>frozen</p>', foreign: o.foreign ?? [] } as T);
      if (script.startsWith('((html, pictures)')) return Promise.resolve('<!doctype html><p>with pictures</p>' as T);
      if (script.includes('prefers-color-scheme: dark')) return Promise.resolve((o.dark ?? true) as T);
      return Promise.reject(new Error('unexpected script'));
    },
    viewportSize: () => (o.size === undefined ? { width: 402, height: 874 } : o.size),
    setViewportSize: () => {
      return Promise.reject(new Error('unexpected resize'));
    },
    screenshot: () => {
      return Promise.reject(new Error('unexpected picture'));
    },
  };
  return { page, scripts };
};

describe('stateName', () => {
  it("makes a test's title a state name of letters, digits, - and _", () => {
    expect(stateName('visual-phone-webkit the map, sheet half')).toBe('visual-phone-webkit-the-map-sheet-half');
    expect(stateName('  ¿¡  ')).toBe('state');
    expect(stateName('-- a list, -- ¿')).toBe('a-list');
    expect(stateName('x'.repeat(100))).toHaveLength(80);
  });
});

describe('frozenPage', () => {
  it("keeps the frozen page as it is when every picture was the page's own", async () => {
    const { page, scripts } = fakePage();
    expect(await frozenPage(page, () => Promise.resolve(undefined))).toBe('<!doctype html><p>frozen</p>');
    expect(scripts).toEqual([FROZEN]);
  });

  it("puts in another origin's pictures from what the page received, and leaves out one it never did", async () => {
    const { page, scripts } = fakePage({
      foreign: [
        { n: 0, src: 'https://tiles.example/1.png' },
        { n: 2, src: 'https://tiles.example/2.png' },
      ],
    });
    const asked: string[] = [];
    const got = await frozenPage(page, (url) => {
      asked.push(url);
      return Promise.resolve(url.endsWith('1.png') ? { body: Buffer.from('png'), type: 'image/png' } : undefined);
    });
    expect(got).toBe('<!doctype html><p>with pictures</p>');
    expect(asked).toEqual(['https://tiles.example/1.png', 'https://tiles.example/2.png']);
    expect(scripts[1]).toContain(
      JSON.stringify({ 0: `data:image/png;base64,${Buffer.from('png').toString('base64')}` }),
    );
    expect(scripts[1]).not.toContain('"2"');
  });

  it('keeps the frozen page when no picture from another origin was received', async () => {
    const { page } = fakePage({ foreign: [{ n: 0, src: 'https://tiles.example/1.png' }] });
    expect(await frozenPage(page, () => Promise.resolve(undefined))).toBe('<!doctype html><p>frozen</p>');
  });
});

describe('lintVisualState', () => {
  const out = () => mkdtempSync(path.join(tmpdir(), 'vr-'));
  // the conditions as the live page gave them (live.ts's own tests measure a real one)
  const STRESSED = [{ condition: 'a 320px screen', build: { width: 320, height: 600, items: [] } }];
  type Args = Parameters<typeof lintVisualState>;
  type Options = NonNullable<Args[4]>;
  const lint = (...[page, title, dir, received, linting]: [Args[0], string, string, Args[3], Options['linting']?]) =>
    lintVisualState(page, title, dir, received, { linting, stressing: () => Promise.resolve(STRESSED) });

  it("writes the frozen page and lints it at the test's own size and theme", async () => {
    const dir = out();
    const inputs: unknown[] = [];
    const { page } = fakePage({ dark: false, size: { width: 390, height: 800 } });
    const got = await lint(
      page,
      'phone the home page',
      dir,
      () => Promise.resolve(undefined),
      (i) => {
        inputs.push(i);
        return Promise.resolve({ findings: [], checked: 12 } as never);
      },
    );
    expect(got).toBeNull();
    const file = path.join(dir, 'phone-the-home-page.html');
    expect(readFileSync(file, 'utf8')).toBe('<!doctype html><p>frozen</p>');
    expect(inputs).toEqual([
      {
        name: 'phone-the-home-page',
        out: dir,
        url: file,
        steps: [{ run: RESCROLLED }],
        width: 390,
        height: 800,
        stress: STRESSED,
        scheme: 'light',
      },
    ]);
  });

  it('lints a dark page in its own theme, and a page with no size at the phone size', async () => {
    const inputs: Record<string, unknown>[] = [];
    const { page } = fakePage({ dark: true, size: null });
    await lint(
      page,
      't',
      out(),
      () => Promise.resolve(undefined),
      (i) => {
        inputs.push(i);
        return Promise.resolve({ findings: [], checked: 1 } as never);
      },
    );
    expect(inputs[0]).toMatchObject({ width: 402, height: 874 });
    expect(inputs[0]).not.toHaveProperty('scheme');
  });

  it("leaves a desktop's axe scan to the app's axe-check.ts, and scans a phone's", async () => {
    const inputs: Record<string, unknown>[] = [];
    for (const width of [1470, 402]) {
      await lint(
        fakePage({ size: { width, height: 956 } }).page,
        't',
        out(),
        () => Promise.resolve(undefined),
        (i) => {
          inputs.push(i);
          return Promise.resolve({ findings: [], checked: 1 } as never);
        },
      );
    }
    expect(inputs[0].axe).toBe(false);
    expect(inputs[1]).not.toHaveProperty('axe');
  });

  it('holds a desktop to every rule a phone has but axe, with no harder conditions', async () => {
    const inputs: Record<string, unknown>[] = [];
    const run = (rules: string[]) =>
      lint(
        fakePage({ size: { width: 1470, height: 956 } }).page,
        't',
        out(),
        () => Promise.resolve(undefined),
        (i) => {
          inputs.push(i);
          const findings = rules.map((rule) => ({ rule, severity: 'fix', item: 'a', title: rule, measured: '' }));
          return Promise.resolve({ findings, checked: 1 } as never);
        },
      );
    expect(await run(['components'])).toBeNull();
    expect(await run(['line-length'])).toContain('line-length');
    expect(inputs[0].stress).toEqual([]);
  });

  it('gives the findings as printed when one is to fix, and nothing for marked exceptions alone', async () => {
    const { page } = fakePage();
    const lintWith = (findings: Finding[]) => () => Promise.resolve({ findings, checked: 3 } as never);
    const fix = await lint(page, 't', out(), () => Promise.resolve(undefined), lintWith([finding()]));
    expect(fix).toContain('✗ tap-area: "Save" is too small to tap easily');
    expect(
      await lint(
        page,
        't',
        out(),
        () => Promise.resolve(undefined),
        lintWith([finding({ severity: 'deliberate', reason: 'a pager' })]),
      ),
    ).toBeNull();
  });

  it("holds a built screen to everything but naming its components, which is the review page's", async () => {
    const { page } = fakePage();
    const named = finding({ rule: 'components', title: 'No component is named on this screen' });
    const lintWith = (findings: Finding[]) => () => Promise.resolve({ findings, checked: 3 } as never);
    expect(await lint(page, 't', out(), () => Promise.resolve(undefined), lintWith([named]))).toBeNull();
    const both = await lint(page, 't', out(), () => Promise.resolve(undefined), lintWith([named, finding()]));
    expect(both).toContain('tap-area');
    expect(both).not.toContain('components');
  });

  it('makes the folder it writes to', async () => {
    const dir = path.join(out(), 'a', 'b');
    const { page } = fakePage();
    await lint(
      page,
      't',
      dir,
      () => Promise.resolve(undefined),
      () => Promise.resolve({ findings: [], checked: 0 } as never),
    );
    expect(existsSync(path.join(dir, 't.html'))).toBe(true);
  });

  it('says a lint that crashed, for the run to stop, and still fails', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    const crashing = (why: string) =>
      lint(
        fakePage().page,
        'home',
        out(),
        () => Promise.resolve(undefined),
        () => Promise.reject(new Error(why)),
      );
    await expect(crashing('missing value')).rejects.toThrow('missing value');
    await expect(crashing('Target page, context or browser has been closed')).rejects.toThrow('closed');
    expect(log.mock.calls).toEqual([['screenshot check crashed: home: missing value']]);
    log.mockRestore();
  });

  it('marks the sticky bars the axe scan unstuck, before the page is frozen', async () => {
    const { page, scripts } = fakePage();
    await lint(
      page,
      't',
      out(),
      () => Promise.resolve(undefined),
      () => Promise.resolve({ findings: [], checked: 0 } as never),
    );
    expect(scripts.indexOf(MARK_UNSTUCK)).toBe(0);
    expect(scripts.indexOf(FROZEN)).toBe(1);
  });

  it("measures the harder conditions on the test's own page, once its copy is frozen", async () => {
    const { page, scripts } = fakePage();
    const seen: { page: unknown; frozen: number }[] = [];
    const inputs: Record<string, unknown>[] = [];
    await lintVisualState(page, 't', out(), () => Promise.resolve(undefined), {
      linting: (i) => {
        inputs.push(i);
        return Promise.resolve({ findings: [], checked: 0 } as never);
      },
      stressing: (p) => {
        seen.push({ page: p, frozen: scripts.filter((x) => x === FROZEN).length });
        return Promise.resolve(STRESSED);
      },
    });
    expect(seen).toEqual([{ page, frozen: 1 }]);
    expect(inputs[0].stress).toBe(STRESSED);
  });
});

describe('lintVisualState with a gate (passed.ts)', () => {
  const run = async (passed: boolean, findings: Finding[]) => {
    const records: string[] = [];
    const screens: object[] = [];
    let linted = false;
    const found = await lintVisualState(
      fakePage({ dark: true }).page,
      't',
      mkdtempSync(path.join(tmpdir(), 'vr-')),
      () => Promise.resolve(undefined),
      {
        linting: () => {
          linted = true;
          return Promise.resolve({ findings, checked: 1 } as never);
        },
        stressing: () => Promise.resolve([]),
        gating: () => ({
          key: (screen) => String(screens.push(screen)),
          passed: () => passed,
          record: (verb) => records.push(verb),
        }),
      },
    );
    return { found, linted, records, screens };
  };

  it('skips a screen that already passed, and records the skip', async () => {
    expect(await run(true, [finding()])).toMatchObject({ found: null, linted: false, records: ['skipped'] });
  });

  it('records a screen that passes now, and not one that fails', async () => {
    const passed = await run(false, []);
    expect(passed).toMatchObject({ found: null, linted: true, records: ['passed'] });
    expect(passed.screens).toEqual([
      { html: expect.stringContaining('<') as unknown, width: 402, height: 874, dark: true },
    ]);
    expect(await run(false, [finding()])).toMatchObject({ linted: true, records: [] });
  });
});
