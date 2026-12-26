// The motion lengths the capture reads before it calms the page, in a real WebKit page.
import { existsSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { webkit } from 'playwright';
import { describe, expect, it } from 'vitest';
import { capture, cropScreen, hitsInside } from './capture.ts';
import { sharedOpen } from './test-capture.ts';

const open = sharedOpen();
const hasBrowser = (() => {
  try {
    return existsSync(webkit.executablePath());
  } catch {
    return false;
  }
})();

const page = (body: string, css = '') => {
  const f = path.join(mkdtempSync(path.join(tmpdir(), 'mo-')), 'index.html');
  writeFileSync(
    f,
    `<!doctype html><html lang="en"><meta charset="utf-8"><title>t</title><style>body{margin:0;font:16px system-ui;background:#fff;color:#000}${css}</style><body><main><h1>Hi</h1>${body}</main>`,
  );
  return `file://${f}`;
};

describe.skipIf(!hasBrowser)('motion lengths in the capture, in a real browser', () => {
  it('reads a transition and a finite animation, in ms, where the element sits', async () => {
    const { screen } = await capture(
      page(
        '<button id="b">Save</button><p class="p">Hi</p>',
        '@keyframes pop{to{opacity:1}}#b{transition:opacity 0.3s,transform 120ms}.p{animation:pop 1s 1}',
      ),
      [],
      402,
      700,
      open,
    );
    const got = (screen.motion ?? []).map((m) => [m.target, m.what, m.ms]);
    expect(got).toContainEqual(['button "Save"', 'transition of opacity', 300]);
    expect(got).toContainEqual(['button "Save"', 'transition of transform', 120]);
    expect(got).toContainEqual(['p "Hi"', 'animation pop', 1000]);
    const b = screen.motion?.find((m) => m.what === 'transition of opacity');
    expect(b?.box.w).toBeGreaterThan(0);
  });

  it('leaves out an infinite animation, a hidden element and a page with no motion', async () => {
    const { screen } = await capture(
      page(
        '<div id="s" style="width:10px;height:10px;animation:spin 1s linear infinite"></div><button style="display:none;transition:opacity 5s">x</button>',
        '@keyframes spin{to{transform:rotate(1turn)}}',
      ),
      [],
      402,
      700,
      open,
    );
    expect(screen.motion).toEqual([]);
  });

  it("puts a scrolled page's motion at the viewport top, as it does the items", async () => {
    const { screen } = await capture(
      page(
        '<div style="height:900px"></div><button id="b" style="width:60px;height:44px;transition:opacity 400ms">Go</button>',
      ),
      [{ scroll: 800 }],
      402,
      700,
      open,
    );
    const hit = screen.motion?.find((m) => m.ms === 400);
    expect(hit?.box.y).toBeGreaterThan(0);
    expect(hit?.box.y).toBeLessThan(700);
  });

  it("cuts a component's motion to the component, with its corner as 0,0", async () => {
    const { screen } = await capture(
      page(
        '<div id="c" style="margin:100px 30px;width:200px;height:80px"><button style="display:block;margin:10px;width:60px;height:44px;transition:opacity 400ms">In</button></div><button style="width:60px;height:44px;transition:opacity 500ms">Out</button>',
      ),
      [],
      402,
      700,
      open,
      '#c',
    );
    expect(screen.motion?.map((m) => m.ms)).toEqual([400]);
    expect(screen.motion?.[0].box.x).toBe(10);
    expect(screen.motion?.[0].box.y).toBeLessThan(2);
  });

  it('cycles a short property list over the durations, as CSS does', async () => {
    const { screen } = await capture(
      page(
        '<button style="width:60px;height:44px;transition-property:opacity,transform;transition-duration:100ms,300ms,500ms">Go</button>',
      ),
      [],
      402,
      700,
      open,
    );
    expect((screen.motion ?? []).map((m) => [m.what, m.ms])).toEqual([
      ['transition of opacity', 100],
      ['transition of transform', 300],
      ['transition of opacity', 500],
    ]);
  });

  it('leaves out what is below the fold and what a closed details holds', async () => {
    const { screen } = await capture(
      page(
        '<div style="height:2000px"></div><button style="transition:opacity 400ms">Far</button><details><summary>More</summary><button style="transition:opacity 500ms">Hidden</button></details>',
      ),
      [],
      402,
      700,
      open,
    );
    expect(screen.motion).toEqual([]);
  });
});

describe('hitsInside: the centre decides, the bottom edge is outside', () => {
  const at = (x: number, y: number) => ({ box: { x, y, w: 10, h: 10 } });
  it('keeps a centre on the top and left edges and on the right edge, drops one on the bottom edge or past any', () => {
    // centres are at x+5, y+5 for a 100 wide, 60 tall picture
    expect(hitsInside([at(-5, -5)], 100, 60)).toHaveLength(1);
    expect(hitsInside([at(95, 0)], 100, 60)).toHaveLength(1);
    expect(hitsInside([at(-6, 0)], 100, 60)).toHaveLength(0);
    expect(hitsInside([at(96, 0)], 100, 60)).toHaveLength(0);
    expect(hitsInside([at(0, -6)], 100, 60)).toHaveLength(0);
    expect(hitsInside([at(0, 54)], 100, 60)).toHaveLength(1);
    expect(hitsInside([at(0, 55)], 100, 60)).toHaveLength(0);
  });
  it('moves the motion hits by the component corner and the scroll, and cuts them the same way', () => {
    const m = (x: number, y: number) => ({
      target: 't',
      what: 'w',
      ms: 100,
      box: { x, y, w: 10, h: 10 },
    });
    const crop = { x: 100, y: 100, w: 50, h: 50, sx: 20, sy: 30 };
    const out = cropScreen({ width: 402, height: 800, items: [], motion: [m(125, 135), m(300, 300)] }, crop, 800);
    expect(out.motion).toEqual([m(5, 5)]);
    expect(cropScreen({ width: 402, height: 800, items: [] }, crop, 800)).not.toHaveProperty('motion');
  });
});
