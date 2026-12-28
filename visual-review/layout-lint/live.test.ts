// @vitest-environment node
// live.ts's ordering, with a fake page: apply each condition, resize, measure and undo, whatever
// fails. Measures from the viewport top at the page's pixel ratio (live.integration.test.ts has a real
// page).
import { describe, expect, it } from 'vitest';
import { quickPng } from '../../lib/test-pixels.ts';
import { STRESS } from './capture.ts';
import {
  applying,
  CALMED,
  liveStress,
  measureLive,
  nudge,
  PAINTED,
  RESCROLL,
  SCROLLS,
  SETTLED,
  UNCALMED,
  UNDO,
  UNPAINTED,
  type LivePage,
} from './live.ts';
import { MEASURE } from './measure.ts';
import { overlapping, wordsNearControls } from './rules.ts';
import type { Item, Screen } from './types.ts';

const measured = (controlAt?: number): Screen => ({
  width: 402,
  height: 600,
  items: [
    { id: 'i', label: '"Hi"', kind: 'text', box: { x: 10, y: 500, w: 20, h: 10 } },
    ...(controlAt === undefined
      ? []
      : [{ id: 'c', label: '"Go"', kind: 'control' as const, box: { x: controlAt, y: 500, w: 40, h: 40 } }]),
  ],
});

/** A page that answers the lint's scripts, and writes down each step it was asked for. */
const fakePage = (
  o: {
    size?: { width: number; height: number } | null;
    scrolled?: number;
    failAt?: number;
    /** where a control sits, to the words' right: none by default */
    control?: number;
  } = {},
) => {
  const log: string[] = [];
  let measures = 0;
  const page: LivePage = {
    evaluate: async <T>(script: string) => {
      const step =
        script === UNPAINTED
          ? 'unpaint'
          : script === PAINTED
            ? 'paint'
            : script === SETTLED
              ? 'settled'
              : script === CALMED
                ? 'calm'
                : script === UNCALMED
                  ? 'uncalm'
                  : script === UNDO
                    ? 'undo'
                    : script === SCROLLS
                      ? 'scrolls'
                      : script === RESCROLL
                        ? 'rescroll'
                        : script.includes(MEASURE)
                          ? 'measure'
                          : Object.entries(STRESS).find(([, s]) => s && script === applying(s))?.[0];
      if (step) log.push(step);
      if (step === 'measure') {
        measures += 1;
        if (measures === o.failAt) throw new Error('measure failed');
        return measured(o.control) as T;
      }
      if (script === 'window.scrollY') return (o.scrolled ?? 0) as T;
      if (script === 'devicePixelRatio') return 1 as T;
      return true as T;
    },
    viewportSize: () => (o.size === undefined ? { width: 390, height: 700 } : o.size),
    setViewportSize: async (s) => {
      log.push(`size ${s.width}x${s.height}`);
    },
    screenshot: async ({ clip }) => {
      log.push(`picture ${clip.width}x${clip.height}`);
      return quickPng({
        width: clip.width,
        height: clip.height,
        data: new Uint8Array(clip.width * clip.height * 4),
      });
    },
  };
  return { page, log };
};

describe('measureLive', () => {
  it('waits for the page to rest and measures it, with no picture when no words are near a control', async () => {
    const { page, log } = fakePage({ control: 34 });
    expect(await measureLive(page)).toEqual(measured(34));
    expect(log).toEqual(['settled', 'measure']);
  });

  it('paints and pictures the page at its own size when words could run into a control', async () => {
    // the control starts where the words' box ends: ink reaching past the box would run into it
    const { page, log } = fakePage({ control: 30 });
    await measureLive(page);
    expect(log).toEqual(['settled', 'measure', 'paint', 'picture 402x600', 'unpaint']);
  });

  it("measures a scrolled page from the viewport's top", async () => {
    const { page } = fakePage({ scrolled: 300 });
    expect((await measureLive(page)).items[0].box.y).toBe(200);
  });
});

describe('nudge', () => {
  it('makes the page a pixel narrower, lets it answer, and puts it back', async () => {
    const { page, log } = fakePage();
    await nudge(page, { width: 390, height: 700 });
    expect(log).toEqual(['size 389x700', 'settled', 'size 390x700']);
  });
});

describe('liveStress', () => {
  it('measures the page as it stands, then each condition, putting each back before the next', async () => {
    const { page, log } = fakePage();
    const stress = await liveStress(page);
    expect(stress.map((s) => s.condition)).toEqual(Object.keys(STRESS));
    // every condition is held to the one screen measured as the page stood
    const before = stress[0].before;
    expect(before).toEqual(measured());
    expect(stress.every((s) => s.before === before && s.build !== before)).toBe(true);
    const text = (c: string) => [
      'scrolls',
      c,
      'size 389x700',
      'settled',
      'size 390x700',
      'settled',
      'measure',
      'undo',
      'settled',
      'rescroll',
    ];
    expect(log).toEqual([
      'calm',
      'unpaint',
      'size 389x700',
      'settled',
      'size 390x700',
      'settled',
      'measure',
      ...text('text at 200%'),
      ...text('text spacing (WCAG 1.4.12)'),
      ...text('text twice as long'),
      ...text('a long name'),
      'scrolls',
      'size 320x700',
      'settled',
      'measure',
      'size 390x700',
      'settled',
      'rescroll',
      'paint',
      'uncalm',
    ]);
  });

  it('takes a condition back off, and the calm, when measuring under it fails', async () => {
    const { page, log } = fakePage({ failAt: 2 });
    await expect(liveStress(page)).rejects.toThrow('measure failed');
    expect(log.slice(-4)).toEqual(['measure', 'undo', 'paint', 'uncalm']);
  });

  it('puts the screen back to its width when measuring it at 320px fails', async () => {
    const { page, log } = fakePage({ failAt: 6 });
    await expect(liveStress(page)).rejects.toThrow('measure failed');
    expect(log.slice(-6)).toEqual(['size 320x700', 'settled', 'measure', 'size 390x700', 'paint', 'uncalm']);
  });

  it('takes a page with no size of its own to be a phone', async () => {
    const { page, log } = fakePage({ size: null });
    await liveStress(page);
    expect(log).toContain('size 401x874');
    expect(log).toContain('size 320x874');
  });
});

describe('where ink could run into a control', () => {
  // words at 100 to 200 across and 100 to 120 down, their ink reaching 3px past that
  const words: Item = { id: 't', label: '"Words"', kind: 'text', box: { x: 100, y: 100, w: 100, h: 20 } };
  const page = (x: number, y: number): Screen => ({
    width: 402,
    height: 600,
    items: [words, { id: 'c', label: '"Go"', kind: 'control', box: { x, y, w: 50, h: 20 } }],
  });
  const near = (x: number, y: number) => wordsNearControls(page(x, y), 3);

  it('needs more than 2px shared across, on either side', () => {
    expect([near(201, 100), near(200.5, 100)]).toEqual([false, true]);
    expect([near(49, 100), near(49.5, 100)]).toEqual([false, true]);
  });

  it('needs more than 2px shared down, above or below', () => {
    expect([near(150, 121), near(150, 120)]).toEqual([false, true]);
    expect([near(150, 79), near(150, 79.5)]).toEqual([false, true]);
  });

  it('reports a run-in only past 2px each way', () => {
    const at = (x: number, y: number) => overlapping(page(x, y)).map((f) => f.item);
    expect([at(198, 100), at(197, 100)]).toEqual([[], ['t']]);
    expect([at(150, 118), at(150, 117)]).toEqual([[], ['t']]);
  });
});
