import { describe, expect, it } from 'vitest';
import { literal, panelPass } from './panels.ts';
import type { Page } from './crawl.ts';
import type { Step } from './keys.ts';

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
