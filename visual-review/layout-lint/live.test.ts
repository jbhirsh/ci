// @vitest-environment node
// live.ts's order of things, with a fake page: each condition put on, the page told of a resize,
// measured and taken back off, whatever fails; the screen measured from the viewport's top at the
// page's own pixel ratio (live.real.test.ts has a real page's).
import { describe, expect, it } from 'vitest';
import { PIXELS } from '../../lib/pixels.ts';
import { STRESS } from './capture.ts';
import {
  applying,
  CALMED,
  liveStress,
  measureLive,
  nudge,
  RESCROLL,
  SCROLLS,
  SETTLED,
  UNCALMED,
  UNDO,
  type LivePage,
} from './live.ts';
import { MEASURE } from './measure.ts';
import type { Screen } from './types.ts';

const measured = (): Screen => ({
  width: 402,
  height: 600,
  items: [{ id: 'i', label: '"Hi"', kind: 'text', box: { x: 10, y: 500, w: 20, h: 10 } }],
});

/** A page that answers the lint's scripts, and writes down each step it was asked for. */
const fakePage = (
  o: { size?: { width: number; height: number } | null; scrolled?: number; failAt?: number } = {},
) => {
  const log: string[] = [];
  let measures = 0;
  const page: LivePage = {
    evaluate: async <T>(script: string) => {
      const step =
        script === SETTLED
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
        return measured() as T;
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
      return PIXELS.write({
        width: clip.width,
        height: clip.height,
        data: new Uint8Array(clip.width * clip.height * 4),
      });
    },
  };
  return { page, log };
};

describe('measureLive', () => {
  it('waits for the page to rest, measures it, and takes its picture at its own size', async () => {
    const { page, log } = fakePage();
    expect(await measureLive(page)).toEqual(measured());
    expect(log).toEqual(['settled', 'measure', 'picture 402x600']);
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
      'picture 402x600',
      'undo',
      'settled',
      'rescroll',
    ];
    expect(log).toEqual([
      'calm',
      'size 389x700',
      'settled',
      'size 390x700',
      'settled',
      'measure',
      'picture 402x600',
      ...text('text at 200%'),
      ...text('text spacing (WCAG 1.4.12)'),
      ...text('text twice as long'),
      ...text('a long name'),
      'scrolls',
      'size 320x700',
      'settled',
      'measure',
      'picture 402x600',
      'size 390x700',
      'settled',
      'rescroll',
      'uncalm',
    ]);
  });

  it('takes a condition back off, and the calm, when measuring under it fails', async () => {
    const { page, log } = fakePage({ failAt: 2 });
    await expect(liveStress(page)).rejects.toThrow('measure failed');
    expect(log.slice(-3)).toEqual(['measure', 'undo', 'uncalm']);
  });

  it('puts the screen back to its width when measuring it at 320px fails', async () => {
    const { page, log } = fakePage({ failAt: 6 });
    await expect(liveStress(page)).rejects.toThrow('measure failed');
    expect(log.slice(-5)).toEqual(['size 320x700', 'settled', 'measure', 'size 390x700', 'uncalm']);
  });

  it('takes a page with no size of its own to be a phone', async () => {
    const { page, log } = fakePage({ size: null });
    await liveStress(page);
    expect(log).toContain('size 401x874');
    expect(log).toContain('size 320x874');
  });
});
