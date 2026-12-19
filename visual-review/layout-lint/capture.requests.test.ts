// The desktop flake: a state measured while the page's own data was still on its way showed a different screen from
// one measured after it. The capture waits until every request the page made has been answered (events, no timer).
import { describe, expect, it, vi } from 'vitest';
import { capture } from './capture.ts';
import type { Browser, Page } from './capture.ts';
import { PIXELS } from '../../lib/pixels.ts';
import { SCALE } from './capture.ts';
import type { Screen } from './types.ts';

/** A blank picture of the size a 4x capture of `w` by `h` CSS pixels would be. */
const png = (w: number, h: number) =>
  PIXELS.write({
    width: w * SCALE,
    height: h * SCALE,
    data: new Uint8Array(w * SCALE * h * SCALE * 4).fill(255),
  });

type Req = { resourceType: () => string };
const req = (type = 'fetch'): Req => ({ resourceType: () => type });

function fake() {
  const calls: string[] = [];
  const on: Record<string, (r: Req) => void> = {};
  const screen: Screen = { width: 40, height: 40, items: [] };
  const page = {
    goto: async () => void calls.push('goto'),
    click: async () => undefined,
    fill: async () => undefined,
    keyboard: { press: async () => undefined },
    locator: () => ({ waitFor: async () => undefined }),
    addStyleTag: async () => undefined,
    mouse: { move: async () => undefined },
    on: (e: string, cb: (r: Req) => void) => void (on[e] = cb),
    evaluate: async <T>(f: unknown) => {
      if (String(f).includes('lint-axe')) return [] as T;
      if (String(f).includes('__lintScope')) calls.push('measure');
      if (f === 'document.documentElement.scrollHeight') return 900 as T;
      if (f === 'window.scrollY') return 0 as T;
      return screen as T;
    },
    screenshot: async (o: { clip: { width: number; height: number } }) =>
      png(o.clip.width, o.clip.height),
  } as unknown as Page;
  const open = async (): Promise<Browser> => ({
    newPage: async () => page,
    close: async () => undefined,
  });
  return { calls, on, open, page };
}

describe('capture waits for the page to have its data', () => {
  it('measures only once every request the page made has been answered', async () => {
    const f = fake();
    const a = req();
    const open: typeof f.open = async () => {
      const b = await f.open();
      return {
        ...b,
        newPage: async (o) => {
          const p = await b.newPage(o);
          // the page's own request starts as it is opened, and is still out when the steps are done
          const goto = p.goto;
          p.goto = async (u) => {
            await goto(u);
            f.on.request(a);
          };
          return p;
        },
      };
    };
    const shot = capture('http://x/', [], 40, 40, open);
    await Promise.resolve();
    await new Promise((r) => setTimeout(r, 0));
    expect(f.calls).not.toContain('measure');
    f.on.requestfinished(a);
    await shot;
    expect(f.calls).toContain('measure');
  });

  it('is not held by a stream that never ends, a failed request, or a page that made none', async () => {
    const f = fake();
    const stream = req('eventsource');
    const failed = req();
    const open: typeof f.open = async () => {
      const b = await f.open();
      return {
        ...b,
        newPage: async (o) => {
          const p = await b.newPage(o);
          const goto = p.goto;
          p.goto = async (u) => {
            await goto(u);
            f.on.request(stream);
            f.on.request(failed);
            f.on.requestfailed(failed);
          };
          return p;
        },
      };
    };
    await capture('http://x/', [], 40, 40, open);
    expect(f.calls).toContain('measure');
    const none = fake();
    none.page.on = undefined as never;
    await capture('http://x/', [], 40, 40, none.open);
    expect(none.calls).toContain('measure');
  });

  it('gives up on a request nobody answers after ten seconds, so a hang ends', async () => {
    vi.useFakeTimers();
    try {
      const f = fake();
      const open: typeof f.open = async () => {
        const b = await f.open();
        return {
          ...b,
          newPage: async (o) => {
            const p = await b.newPage(o);
            const goto = p.goto;
            p.goto = async (u) => {
              await goto(u);
              f.on.request(req());
            };
            return p;
          },
        };
      };
      const shot = capture('http://x/', [], 40, 40, open);
      await vi.advanceTimersByTimeAsync(9_999);
      expect(f.calls).not.toContain('measure');
      await vi.advanceTimersByTimeAsync(1);
      await shot;
      expect(f.calls).toContain('measure');
    } finally {
      vi.useRealTimers();
    }
  });
});
