// The desktop flake: a state measured before the page's data arrived differed from one after. The capture waits for
// every request's answer (events, no timer).
import { describe, expect, it, vi } from 'vitest';
import { capture as captured } from './capture.ts';
import type { Browser, Page } from './capture.ts';
import { quickPng } from '../../lib/test-pixels.ts';
import { SCALE } from './capture.ts';
import type { Screen } from './types.ts';

// Only the page runs axe-core, and these tests' page is a stand-in: its text stands in too.
vi.mock('../../lib/app.ts', () => ({ importFromApp: () => Promise.resolve({ default: { source: '/* axe */' } }) }));

/** A blank picture of the size a 4x capture of `w` by `h` CSS pixels would be. */
const png = (w: number, h: number) =>
  quickPng({
    width: w * SCALE,
    height: h * SCALE,
    data: new Uint8Array(w * SCALE * h * SCALE * 4).fill(255),
  });

/** `capture` with no picture, as these tests read only when it measures. */
const capture = (url: string, steps: [], width: number, height: number, open: () => Promise<Browser>) =>
  captured(url, steps, { width, height, open, band: false, keep: false, scheme: 'dark', axe: false, picture: false });

type Req = { resourceType: () => string; url: () => string };
const req = (type = 'fetch'): Req => ({ resourceType: () => type, url: () => `http://x/${type}` });

function fake() {
  const calls: string[] = [];
  const on: Record<string, (r: Req) => void> = {};
  const screen: Screen = { width: 40, height: 40, items: [] };
  const page = {
    goto: () => Promise.resolve(void calls.push('goto')),
    click: () => Promise.resolve(undefined),
    fill: () => Promise.resolve(undefined),
    keyboard: { press: () => Promise.resolve(undefined) },
    locator: () => ({ waitFor: () => Promise.resolve(undefined) }),
    addStyleTag: () => Promise.resolve(undefined),
    mouse: { move: () => Promise.resolve(undefined) },
    on: (e: string, cb: (r: Req) => void) => void (on[e] = cb),
    evaluate: <T>(f: unknown) => {
      if (String(f).includes('lint-axe')) return Promise.resolve([] as T);
      if (String(f).includes('__lintScope')) calls.push('measure');
      if (f === 'document.documentElement.scrollHeight') return Promise.resolve(900 as T);
      if (f === 'window.scrollY') return Promise.resolve(0 as T);
      return Promise.resolve(screen as T);
    },
    screenshot: (o: { clip: { width: number; height: number } }) => Promise.resolve(png(o.clip.width, o.clip.height)),
  } as unknown as Page;
  const open = (): Promise<Browser> =>
    Promise.resolve({
      newPage: () => Promise.resolve(page),
      close: () => Promise.resolve(undefined),
    });
  return { calls, on, open, page };
}

describe('capture with no picture', () => {
  it('takes no screenshot and hands over no bytes', async () => {
    const f = fake();
    const shot = vi.spyOn(f.page, 'screenshot');
    const { png: bytes } = await capture('http://x', [], 40, 40, f.open);
    expect(shot).not.toHaveBeenCalled();
    expect(bytes).toHaveLength(0);
  });
});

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
    none.page.on = undefined;
    await capture('http://x/', [], 40, 40, none.open);
    expect(none.calls).toContain('measure');
  });

  it('fails on a request nobody answers after ten seconds, naming it', async () => {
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
      let gaveUp = false;
      shot.catch(() => (gaveUp = true));
      const failed = expect(shot).rejects.toThrow(
        "no answer after 10 s, so the screen can't be measured: http://x/fetch",
      );
      await vi.advanceTimersByTimeAsync(9_999);
      expect(gaveUp).toBe(false);
      await vi.advanceTimersByTimeAsync(1);
      await failed;
      expect(f.calls).not.toContain('measure');
    } finally {
      vi.useRealTimers();
    }
  });
});
