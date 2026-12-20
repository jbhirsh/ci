// @vitest-environment node
// visual-run.ts: a visual test's screen frozen to one file and linted, with a fake page and a fake
// lint (the real lint's browser runs are measure.real.test.ts's).
import { existsSync, mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import type { Finding } from './types.ts';
import { FROZEN, frozenPage, lintVisualState, stateName, type VisualPage } from './visual-run.ts';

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
    evaluate: async <T>(script: string) => {
      scripts.push(script);
      if (script === FROZEN)
        return { html: '<!doctype html><p>frozen</p>', foreign: o.foreign ?? [] } as T;
      if (script.startsWith('((html, pictures)')) return '<!doctype html><p>with pictures</p>' as T;
      if (script.includes('prefers-color-scheme: dark')) return (o.dark ?? true) as T;
      throw new Error('unexpected script');
    },
    viewportSize: () => (o.size === undefined ? { width: 402, height: 874 } : o.size),
  };
  return { page, scripts };
};

describe('stateName', () => {
  it("makes a test's title a state name of letters, digits, - and _", () => {
    expect(stateName('visual-phone-webkit the map, sheet half')).toBe(
      'visual-phone-webkit-the-map-sheet-half',
    );
    expect(stateName('  ¿¡  ')).toBe('state');
    expect(stateName('-- a list, -- ¿')).toBe('a-list');
    expect(stateName('x'.repeat(100))).toHaveLength(80);
  });
});

describe('frozenPage', () => {
  it("keeps the frozen page as it is when every picture was the page's own", async () => {
    const { page, scripts } = fakePage();
    expect(await frozenPage(page, async () => undefined)).toBe('<!doctype html><p>frozen</p>');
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
    const got = await frozenPage(page, async (url) => {
      asked.push(url);
      return url.endsWith('1.png') ? { body: Buffer.from('png'), type: 'image/png' } : undefined;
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
    expect(await frozenPage(page, async () => undefined)).toBe('<!doctype html><p>frozen</p>');
  });
});

describe('lintVisualState', () => {
  const out = () => mkdtempSync(path.join(tmpdir(), 'vr-'));

  it("writes the frozen page and lints it at the test's own size and theme", async () => {
    const dir = out();
    const inputs: unknown[] = [];
    const { page } = fakePage({ dark: false, size: { width: 390, height: 800 } });
    const got = await lintVisualState(
      page,
      'phone the home page',
      dir,
      async () => undefined,
      async (i) => {
        inputs.push(i);
        return { findings: [], checked: 12 } as never;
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
        width: 390,
        height: 800,
        scheme: 'light',
      },
    ]);
  });

  it('lints a dark page in its own theme, and a page with no size at the phone size', async () => {
    const inputs: Record<string, unknown>[] = [];
    const { page } = fakePage({ dark: true, size: null });
    await lintVisualState(
      page,
      't',
      out(),
      async () => undefined,
      async (i) => {
        inputs.push(i as never);
        return { findings: [], checked: 1 } as never;
      },
    );
    expect(inputs[0]).toMatchObject({ width: 402, height: 874 });
    expect(inputs[0]).not.toHaveProperty('scheme');
  });

  it('gives the findings as printed when one is to fix, and nothing for marked exceptions alone', async () => {
    const { page } = fakePage();
    const lintWith = (findings: Finding[]) => async () => ({ findings, checked: 3 }) as never;
    const fix = await lintVisualState(
      page,
      't',
      out(),
      async () => undefined,
      lintWith([finding()]),
    );
    expect(fix).toContain('✗ tap-area: "Save" is too small to tap easily');
    expect(
      await lintVisualState(
        page,
        't',
        out(),
        async () => undefined,
        lintWith([finding({ severity: 'deliberate', reason: 'a pager' })]),
      ),
    ).toBeNull();
  });

  it("holds a built screen to everything but naming its components, which is the review page's", async () => {
    const { page } = fakePage();
    const named = finding({ rule: 'components', title: 'No component is named on this screen' });
    const lintWith = (findings: Finding[]) => async () => ({ findings, checked: 3 }) as never;
    expect(
      await lintVisualState(page, 't', out(), async () => undefined, lintWith([named])),
    ).toBeNull();
    const both = await lintVisualState(
      page,
      't',
      out(),
      async () => undefined,
      lintWith([named, finding()]),
    );
    expect(both).toContain('tap-area');
    expect(both).not.toContain('components');
  });

  it('makes the folder it writes to', async () => {
    const dir = path.join(out(), 'a', 'b');
    const { page } = fakePage();
    await lintVisualState(
      page,
      't',
      dir,
      async () => undefined,
      async () => ({ findings: [], checked: 0 }) as never,
    );
    expect(existsSync(path.join(dir, 't.html'))).toBe(true);
  });
});
