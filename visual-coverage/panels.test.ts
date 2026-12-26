import { describe, expect, it } from 'vitest';
import { literal, panelPass, panelStep } from './panels.ts';
import type { Page } from './crawl.ts';
import type { Step } from './keys.ts';
import { Unsettled } from './settle.ts';

describe('literal', () => {
  it('quotes a string so that page code reads it back', () => {
    expect(literal('a "b"\n')).toBe('"a \\"b\\"\\n"');
  });

  it('escapes the line separators JSON leaves raw', () => {
    const text = literal('x\u2028y\u2029z');
    expect(text).toBe('"x\\u2028y\\u2029z"');
    expect(JSON.parse(text)).toBe('x\u2028y\u2029z');
  });
});

describe('panelPass, when recording a screen moves the page', () => {
  /** one button that opens the panel Details, which has no tabs and no flow */
  const run = async (moved: boolean) => {
    let shown = false;
    const replays: Step[][] = [];
    const page = {
      evaluate: async (expr: string) => {
        if (expr.includes(".map((el) => el.getAttribute('aria-label')")) return shown ? ['Details'] : [];
        return [];
      },
    } as unknown as Page;
    await panelPass(
      page,
      {
        replayTo: async (steps) => {
          replays.push(steps);
          if (steps.length === 0) shown = false;
        },
        triggers: async () => [{ name: 'Show', sig: 'b' }],
        clickTrigger: async () => void (shown = true),
        links: async () => [],
        add: async () => moved,
        skip: () => undefined,
      },
      { route: '/', path: '/', base: [], only: new Set([0]) },
    );
    return replays.filter((steps) => steps.length > 0);
  };

  it('puts the page back on the screen before reading on', async () => {
    expect(await run(true)).toEqual([[{ scope: 'body', nth: 0, name: 'Show' }]]);
  });

  it('leaves the page alone otherwise', async () => {
    expect(await run(false)).toEqual([]);
  });
});

describe('panelPass, a control that fails', () => {
  /** a button opening the panel Details, whose tab More cannot be clicked, and a flow button that cannot */
  const run = async (failure: Error, { at = 'tab', only = [0] } = {}) => {
    let shown = false;
    const skipped: string[] = [];
    const replays: Step[][] = [];
    const found: string[] = [];
    const click = async () => {
      throw failure;
    };
    const chain = { locator: () => chain, nth: () => chain, click };
    const page = {
      evaluate: async (expr: string) => {
        if (expr.includes(".map((el) => el.getAttribute('aria-label')")) return shown ? ['Details'] : [];
        if (expr.includes("on: ['aria-selected'")) return at === 'tab' ? [{ name: 'More', on: false }] : [];
        if (expr.includes('const flow = new RegExp')) return at === 'flow' ? [{ name: 'Start', nth: 0 }] : [];
        return undefined;
      },
      locator: () => chain,
    } as unknown as Page;
    await panelPass(
      page,
      {
        replayTo: async (steps) => {
          replays.push(steps);
          shown = false;
        },
        triggers: async () => [{ name: 'Show', sig: 'b' }],
        clickTrigger: async () => {
          if (at === 'trigger') throw failure;
          shown = true;
        },
        links: async () => [],
        add: (o) => void found.push(o.key),
        skip: (why) => void skipped.push(why),
      },
      { route: '/', path: '/', base: [], only: new Set(only) },
    );
    return { skipped, found, replays };
  };
  const stuck = new Error('not clickable');

  it('notes a trigger, puts the page back and reads on', async () => {
    const { skipped, found, replays } = await run(stuck, { at: 'trigger' });
    expect(skipped).toEqual(['"Show" (could not be clicked)']);
    expect(found).toEqual([]);
    // At the start, after the failure, and before the flows: each a fresh load.
    expect(replays).toEqual([[], [], []]);
  });

  it('names a trigger the page no longer has by its place', async () => {
    const { skipped } = await run(stuck, { at: 'trigger', only: [5] });
    expect(skipped).toEqual(['"5" (could not be clicked)']);
  });

  it('notes a tab', async () => {
    const { skipped, found } = await run(stuck);
    expect(skipped).toEqual(['"More" (could not be clicked)']);
    expect(found).toEqual(['/ › region:Details']);
  });

  it('notes a flow’s button', async () => {
    const { skipped, found } = await run(stuck, { at: 'flow', only: [] });
    expect(skipped).toEqual(['"Start" (could not be clicked)']);
    expect(found).toEqual([]);
  });

  it.each(['trigger', 'tab', 'flow'])('fails on a %s whose click never settles', async (at) => {
    const hung = run(new Unsettled('hung'), { at, only: at === 'flow' ? [] : [0] });
    await expect(hung).rejects.toThrow('hung');
  });
});

describe('panelStep', () => {
  // without a limit, a covered control would hold the crawl for Playwright's default
  it.each([
    { kind: 'tab', panelAt: 0 },
    { kind: 'flow', panelAt: undefined },
  ] as const)('clicks a $kind step with a limit', async ({ kind, panelAt }) => {
    const limits: unknown[] = [];
    const chain = {
      locator: () => chain,
      nth: () => chain,
      click: async (options: unknown) => void limits.push(options),
    };
    const page = { evaluate: async () => undefined, locator: () => chain } as unknown as Page;
    await panelStep(page, { scope: 'body', nth: 0, name: 'More', kind, panelAt });
    expect(limits).toEqual([{ timeout: 3000 }]);
  });
});
