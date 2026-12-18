// A bar pinned to the bottom of a phone screen is read for whether it reserves the home indicator's
// space, in a real browser: through a class, an inline style and a rule inside @media, and a bar that
// does not, a sticky bar that is not at the edge, and a narrow fixed piece are told apart.
import { existsSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { webkit } from 'playwright';
import { describe, expect, it } from 'vitest';
import { capture } from './capture.ts';
import { lint } from './rules.ts';

const hasBrowser = (() => {
  try {
    return existsSync(webkit.executablePath());
  } catch {
    return false;
  }
})();

const page = (css: string, body: string) => {
  const f = path.join(mkdtempSync(path.join(tmpdir(), 'safearea-')), 'index.html');
  writeFileSync(
    f,
    `<!doctype html><meta charset="utf-8"><style>body{margin:0;font:14px system-ui;background:#000;color:#fff}${css}</style><body>${body}`,
  );
  return `file://${f}`;
};
const BAR = '.bar{position:fixed;left:0;right:0;bottom:0;background:#222;padding:8px 16px}';
const bars = async (css: string, body: string, width = 402) =>
  (await capture(page(css, body), [], width, 600)).screen;

describe.skipIf(!hasBrowser)('a bar pinned to the bottom edge, in a real browser', () => {
  it('is clear when its class pads for the safe area, even inside a media query', async () => {
    const own = await bars(
      `${BAR}.bar{padding-bottom:max(8px,env(safe-area-inset-bottom))}`,
      '<div class="bar"><button>Go</button></div>',
    );
    expect(own.bars).toHaveLength(1);
    expect(own.bars![0].clear).toBe(true);
    const media = await bars(
      `${BAR}@media (max-width:600px){.bar{padding-bottom:calc(8px + env(safe-area-inset-bottom))}}`,
      '<div class="bar"><button>Go</button></div>',
    );
    expect(media.bars![0].clear).toBe(true);
    const inline = await bars(
      BAR,
      '<div class="bar" style="padding-bottom:env(safe-area-inset-bottom)"><button>Go</button></div>',
    );
    expect(inline.bars![0].clear).toBe(true);
  });

  it('is not clear without it, and the lint says so on a phone', async () => {
    const screen = await bars(BAR, '<div class="bar"><button>Go</button></div>');
    expect(screen.bars).toHaveLength(1);
    expect(screen.bars![0].clear).toBe(false);
    expect(screen.bars![0].box.y + screen.bars![0].box.h).toBeCloseTo(600, 0);
    const found = lint(screen).filter((f) => f.rule === 'safearea');
    expect(found).toHaveLength(1);
    expect(found[0].severity).toBe('fix');
  });

  it('leaves out a piece that is not a full-width bar at the bottom edge', async () => {
    const narrow = await bars(
      '.pill{position:fixed;left:16px;width:120px;bottom:0;background:#222}',
      '<div class="pill"><button>Go</button></div>',
    );
    expect(narrow.bars).toEqual([]);
    const high = await bars(
      '.bar{position:fixed;left:0;right:0;top:0;background:#222}',
      '<div class="bar"><button>Go</button></div>',
    );
    expect(high.bars).toEqual([]);
    const hidden = await bars(
      `${BAR}.bar{display:none}`,
      '<div class="bar"><button>Go</button></div><button>Other</button>',
    );
    expect(hidden.bars).toEqual([]);
    const sheet = await bars(
      '.sheet{position:fixed;left:0;right:0;top:0;bottom:0;background:#222}',
      '<div class="sheet"><button>Go</button></div>',
    );
    expect(sheet.bars).toEqual([]);
    const tall = await bars(
      '.sheet{position:fixed;left:0;right:0;bottom:0;height:70%;background:#222}',
      '<div class="sheet"><button>Go</button></div>',
    );
    expect(tall.bars).toEqual([]);
  });

  it('holds a sticky bar stuck to the bottom, and not the desktop screen', async () => {
    const sticky = await bars(
      '.bar{position:sticky;bottom:0;background:#222;padding:8px 16px}body{min-height:900px}',
      '<div style="height:900px"></div><div class="bar"><button>Go</button></div>',
    );
    expect(sticky.bars).toHaveLength(1);
    expect(sticky.bars![0].clear).toBe(false);
    const wide = await bars(BAR, '<div class="bar"><button>Go</button></div>', 1470);
    expect(wide.bars).toHaveLength(1);
    expect(lint(wide).filter((f) => f.rule === 'safearea')).toEqual([]);
  });
});
