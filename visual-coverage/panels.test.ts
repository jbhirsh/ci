import { describe, expect, it } from 'vitest';
import { idsOf, literal, panelPass, panelStep } from './panels.ts';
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
      evaluate: (expr: string) => {
        if (expr.includes(".map((el) => el.getAttribute('aria-label')"))
          return Promise.resolve(shown ? ['Details'] : []);
        return Promise.resolve([]);
      },
    } as unknown as Page;
    await panelPass(
      page,
      {
        replayTo: (steps) => {
          replays.push(steps);
          if (steps.length === 0) shown = false;

          return Promise.resolve();
        },
        triggers: () => Promise.resolve([{ name: 'Show', sig: 'b' }]),
        clickTrigger: () => Promise.resolve(((shown = true), 0)),
        links: () => Promise.resolve([]),
        add: () => Promise.resolve(moved),
        skip: () => undefined,
      },
      { route: '/', path: '/', base: [], only: new Set(idsOf([{ name: 'Show' }])) },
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

describe('panelPass, what it records of each screen', () => {
  /** a button showing a panel, listed twice, with a tab, and a flow button */
  const run = async () => {
    let at = { shown: false, tab: false, flowed: false };
    const found: { open: unknown; steps: Step[] }[] = [];
    const chain = {
      locator: () => chain,
      nth: () => chain,
      click: (o: { trial?: boolean }) => Promise.resolve(void (o.trial || (at = { ...at, tab: true, flowed: true }))),
    };
    const page = {
      evaluate: (expr: string) => {
        if (expr.includes(".map((el) => el.getAttribute('aria-label')"))
          return Promise.resolve(at.shown ? ['Details', 'Details'] : []);
        if (expr.includes("on: ['aria-selected'")) return Promise.resolve([{ name: 'More', on: at.tab }]);
        if (expr.includes('const flow = new RegExp'))
          return Promise.resolve(at.flowed ? [] : [{ name: 'Start', nth: 1 }]);
        if (expr.includes('!== window.__shape')) return Promise.resolve(at.flowed);
        return Promise.resolve(undefined);
      },
      locator: () => chain,
    } as unknown as Page;
    await panelPass(
      page,
      {
        replayTo: (steps) =>
          Promise.resolve(
            void (at = {
              shown: steps.some((step) => !step.kind),
              tab: false,
              flowed: steps.some((step) => step.kind === 'flow'),
            }),
          ),
        triggers: () => Promise.resolve([{ name: 'Show', sig: 'b' }]),
        clickTrigger: () => Promise.resolve(((at.shown = true), 0)),
        links: () => Promise.resolve([]),
        add: ({ open, steps }) => Promise.resolve((found.push({ open, steps }), false)),
        skip: () => undefined,
      },
      { route: '/', path: '/', base: [], only: new Set(idsOf([{ name: 'Show' }])) },
    );
    return found;
  };

  it('records a panel once, then its tab and the flow, each with the clicks that reach it', async () => {
    const show = { scope: 'body', nth: 0, name: 'Show' };
    const region = { role: 'region', name: 'Details' };
    expect(await run()).toEqual([
      { open: [region], steps: [show] },
      {
        open: [region, { role: 'tab', name: 'More' }],
        steps: [show, { scope: 'body', nth: 0, name: 'More', kind: 'tab', panel: 'Details', panelAt: 0 }],
      },
      { open: [{ role: 'step', name: 'Start' }], steps: [{ scope: 'body', nth: 1, name: 'Start', kind: 'flow' }] },
    ]);
  });
});

describe('panelPass, a control that fails', () => {
  /** a button opening the panel Details, whose tab More cannot be clicked, and a flow button that cannot */
  const run = async (failure: Error, { at = 'tab', only = ['Show'] } = {}) => {
    let shown = false;
    const skipped: string[] = [];
    const replays: Step[][] = [];
    const found: string[] = [];
    const click = () => {
      return Promise.reject(failure);
    };
    const chain = { locator: () => chain, nth: () => chain, click };
    const page = {
      evaluate: (expr: string) => {
        if (expr.includes(".map((el) => el.getAttribute('aria-label')"))
          return Promise.resolve(shown ? ['Details'] : []);
        if (expr.includes("on: ['aria-selected'"))
          return Promise.resolve(at === 'tab' ? [{ name: 'More', on: false }] : []);
        if (expr.includes('const flow = new RegExp'))
          return Promise.resolve(at === 'flow' ? [{ name: 'Start', nth: 0 }] : []);
        return Promise.resolve(undefined);
      },
      locator: () => chain,
    } as unknown as Page;
    await panelPass(
      page,
      {
        replayTo: (steps) => {
          replays.push(steps);
          shown = false;

          return Promise.resolve();
        },
        triggers: () => Promise.resolve([{ name: 'Show', sig: 'b' }]),
        clickTrigger: () => {
          if (at === 'trigger') return Promise.reject(failure);
          shown = true;
          return Promise.resolve(0);
        },
        links: () => Promise.resolve([]),
        add: (o) => void found.push(o.key),
        skip: (why) => void skipped.push(why),
      },
      { route: '/', path: '/', base: [], only: new Set(idsOf(only.map((name) => ({ name })))) },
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

  it('notes a trigger this load lacks, and clicks the others', async () => {
    const { skipped, found } = await run(stuck, { at: 'none', only: ['Gone', 'Show'] });
    expect(skipped).toEqual(['"Gone" (not there on every load)']);
    expect(found).toEqual(['/ › region:Details']);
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
    const hung = run(new Unsettled('hung'), { at, only: at === 'flow' ? [] : ['Show'] });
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
      click: (options: unknown) => Promise.resolve(void limits.push(options)),
    };
    const page = { evaluate: () => Promise.resolve(undefined), locator: () => chain } as unknown as Page;
    await panelStep(page, { scope: 'body', nth: 0, name: 'More', kind, panelAt });
    expect(limits).toEqual([{ trial: true, timeout: 3000 }, { timeout: 30_000 }]);
    limits.length = 0;
    // A replayed step's control is known to be there.
    await panelStep(page, { scope: 'body', nth: 0, name: 'More', kind, panelAt }, 30_000);
    expect(limits).toEqual([{ trial: true, timeout: 30_000 }, { timeout: 30_000 }]);
  });
});
