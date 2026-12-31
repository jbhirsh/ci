// What a bar, the screen's edge or an open pop-up covers is not the page's own fault. BoardGames' Coming Soon and
// Wishlist screens showed it. Each case has its pair: the same fault in the clear is still found.
import { existsSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { webkit } from 'playwright';
import { describe, expect, it } from 'vitest';
import { lint } from './rules.ts';
import { oneRule, readsInk, sharedCapture } from './test-capture.ts';

const read = sharedCapture();
const hasBrowser = existsSync(webkit.executablePath());

/** The findings of `rule` on a phone-sized page of `body`, scrolled down by `scroll`. */
async function found(rule: string, body: string, scroll = 0, axe = false) {
  const file = path.join(mkdtempSync(path.join(tmpdir(), 'covered-')), 'index.html');
  writeFileSync(
    file,
    `<!doctype html><html lang="en"><meta charset="utf-8"><title>t</title><body style="margin:0;font:14px system-ui;background:#fff;color:#111;min-height:2000px">
<style>button,a{font:inherit;border:0;background:#eee;padding:0;margin:0;cursor:pointer}.hit{position:relative}.hit::after{content:'';position:absolute;inset:-10px}</style>${body}`,
  );
  const ink = readsInk(rule);
  const { screen } = await read(`file://${file}`, { height: 700, steps: scroll ? [{ scroll }] : [], axe, ink });
  return (ink ? lint(screen).filter((f) => f.rule === rule) : oneRule(screen, rule))
    .filter((f) => rule !== 'axe' || f.measured.startsWith('target-size'))
    .map((f) => `${f.title} · ${f.measured}`);
}

/** An open pop-up over the middle of the screen, where the lint brings each control to judge it. */
const popover = (words: string) =>
  `<button class="hit" aria-expanded="true" aria-controls="pop" style="position:fixed;top:80px;left:20px;width:32px;height:24px">?</button>
<div id="pop" style="position:fixed;top:300px;left:0;width:402px;height:36px;background:#fff;box-shadow:0 4px 12px #0004;z-index:10">${words}</div>`;

describe.skipIf(!hasBrowser)('a control under an open pop-up', () => {
  const row = (cls: string) =>
    `<button ${cls} aria-label="Play" style="position:absolute;top:1000px;left:300px;width:32px;height:24px">&#8594;</button>`;

  it('is judged without the pop-up', async () => {
    expect(await found('tap-area', popover('Arriving') + row('class="hit"'), 800)).toEqual([]);
  });

  it('is still too small when it is small', async () => {
    expect(await found('tap-area', popover('Arriving') + row(''), 800)).toEqual([
      expect.stringContaining('"Play" is too small to tap easily'),
    ]);
  });
});

describe.skipIf(!hasBrowser)('a control behind a panel over the lower screen', () => {
  // A dock over the lower half, and a button just above it, where no centring can move it clear.
  const dock = '<div style="position:fixed;left:0;right:0;bottom:0;height:400px;background:#fff;z-index:5"></div>';
  const row = (cls: string) =>
    `<button ${cls} aria-label="Play" style="position:absolute;top:270px;left:40px;width:32px;height:24px">&#8594;</button>`;

  it('is judged where scrolling moves it clear', async () => {
    expect(await found('tap-area', dock + row('class="hit"'))).toEqual([]);
  });

  it('is still too small when it is small', async () => {
    expect(await found('tap-area', dock + row(''))).toEqual([
      expect.stringContaining('"Play" is too small to tap easily'),
    ]);
  });
});

describe.skipIf(!hasBrowser)('a value beside a label', () => {
  const label = '<span style="position:absolute;top:310px;left:20px;font-size:12px">Keywords</span>';
  const value = '<span style="font-size:14px">Arriving soon</span>';

  it('is no field’s value when the label is a page’s words behind the pop-up it is in', async () => {
    const box = `<div role="tooltip" style="position:absolute;top:302px;left:90px;width:120px;height:32px;display:flex;align-items:center;justify-content:center;background:#fff;border:1px solid #888;border-radius:8px;box-shadow:0 4px 12px #0004;z-index:10">${value}</div>`;
    expect(await found('label-field', label + box)).toEqual([]);
  });

  it('is bigger than its label when both are on the page', async () => {
    const box = `<div style="position:absolute;top:302px;left:90px;width:120px;height:32px;display:flex;align-items:center;justify-content:center;border:1px solid #888;border-radius:8px">${value}</div>`;
    expect(await found('label-field', label + box)).toEqual([expect.stringContaining('bigger than its label')]);
  });
});

const header =
  '<header style="position:sticky;top:0;height:53px;background:#fff;box-shadow:0 1px 0 #ddd;z-index:10">Games</header>';

describe.skipIf(!hasBrowser)('a target axe finds too small', () => {
  const link = (top: number) =>
    `<a href="#a" aria-label="Play one" style="position:absolute;top:${top}px;left:300px;width:32px;height:24px">&#8594;</a>`;
  const nav = (at: string) =>
    `<nav style="position:fixed;${at};left:0;right:0;height:60px;background:#fff;z-index:10">Bar</nav>`;

  it('is not one only because a header is over part of it', async () => {
    const busy = header.replace(
      'Games',
      '<button style="position:absolute;top:8px;left:296px;width:60px;height:36px">Sort</button>',
    );
    expect(await found('axe', busy + link(1030), 1000, true)).toEqual([]);
  });

  it('is not one only because a bar at the bottom is over part of it', async () => {
    expect(await found('axe', nav('bottom:0') + link(1628), 1000, true)).toEqual([]);
  });

  it('is one when it is small in the clear', async () => {
    const tiny = (left: number) =>
      `<button aria-label="Tiny ${left}" style="position:absolute;top:1200px;left:${left}px;width:16px;height:16px"></button>`;
    expect(await found('axe', header + tiny(100) + tiny(117), 1000, true)).not.toEqual([]);
  });
});

const chip = (top: number, shift = 0) =>
  `<button class="hit" style="position:absolute;top:${top}px;left:100px;height:24px;padding:0 8px;display:inline-flex;align-items:center;gap:4px"><svg width="12" height="12" viewBox="0 0 12 12" aria-hidden="true" style="transform:translateY(${shift}px)"><rect width="12" height="12"/></svg>Active</button>`;

describe.skipIf(!hasBrowser)('an icon beside words', () => {
  it('is not off centre because a header hides part of it', async () => {
    expect(await found('aligned', header + chip(1044), 1000)).toEqual([]);
  });

  it('is off centre when it sits low in the clear', async () => {
    expect(await found('aligned', header + chip(1200, 3), 1000)).toContainEqual(
      expect.stringContaining('lower than the words'),
    );
  });
});

describe.skipIf(!hasBrowser)('a bar that sticks under another bar', () => {
  const page = (top: number) =>
    `${header}<div style="height:300px"></div><div style="position:sticky;top:${top}px;height:40px;background:#fff">Filters</div><div style="height:1600px"></div>`;

  it('is hidden there, though scrolling back shows it', async () => {
    expect(await found('buried', page(0), 800)).toEqual([expect.stringContaining('Filters')]);
  });

  it('is fine when it sticks below the other bar', async () => {
    expect(await found('buried', page(53), 800)).toEqual([]);
  });

  it('hides the other bar when drawn over it, though scrolling back shows both', async () => {
    const over = page(0).replace('position:sticky;top:0px', 'position:sticky;z-index:11;top:0px');
    expect(await found('buried', over, 800)).toEqual([expect.stringContaining('Games')]);
  });

  it.each([
    ['overlaps it when only its edge is under, though scrolling back parts them', 49, 1],
    ['does not overlap it when it sticks right below', 53, 0],
  ])('%s', async (_, top, overlaps) => {
    const buttons =
      header.replace('Games', '<button style="position:absolute;inset:0;padding:0">Sort</button>') +
      `<div style="height:300px"></div><div style="position:sticky;top:${top}px;height:40px;background:#fff"><button style="width:100%;height:40px;padding:0">Filters</button></div><div style="height:1600px"></div>`;
    expect(await found('overlapping', buttons, 800)).toHaveLength(overlaps);
  });
});
