// A page scrolled past its body's height is still measured. A card that is one label round a
// checkbox needs no edge.
import { existsSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { webkit } from 'playwright';
import { describe, expect, it } from 'vitest';
import { sharedCapture } from './test-capture.ts';

const read = sharedCapture();
const hasBrowser = (() => {
  try {
    return existsSync(webkit.executablePath());
  } catch {
    return false;
  }
})();

async function screenOf(body: string, run = '', ink = false) {
  const f = path.join(mkdtempSync(path.join(tmpdir(), 'scrolled-')), 'index.html');
  writeFileSync(f, `<!doctype html><meta charset="utf-8"><body style="margin:0;font:16px/24px system-ui">${body}`);
  return (await read(`file://${f}`, { steps: run ? [{ run }] : [], height: 400, ink })).screen;
}

describe.skipIf(!hasBrowser)('a page scrolled past the height of its body, in a real browser', () => {
  it('measures what is on the screen, and not what is above it', async () => {
    const screen = await screenOf(
      '<style>body{height:400px}</style><p style="margin:0">Top</p><div style="height:600px"></div><p style="margin:0">Far down</p><div style="height:300px"></div>',
      'window.scrollTo(0, 500)',
    );
    const labels = screen.items.map((i) => i.label);
    expect(labels).toContain('"Far down"');
    expect(labels).not.toContain('"Top"');
  });
});

describe.skipIf(!hasBrowser)('what is scrolled past, in a real browser', () => {
  const tall = (body: string, run = 'window.scrollTo(0, 500)') =>
    screenOf(`<style>body{height:400px}</style>${body}<div style="height:900px"></div>`, run);
  const labels = async (body: string, run?: string) => (await tall(body, run)).items.map((i) => i.label);

  it('walks a body that hides its sideways overflow', async () => {
    const screen = await screenOf(
      '<style>body{height:400px;overflow-x:hidden}</style><div style="height:600px"></div><p style="margin:0">Far down</p><div style="height:900px"></div>',
      'window.scrollTo(0, 500)',
    );
    expect(screen.items.map((i) => i.label)).toContain('"Far down"');
  });

  it('takes along what a clipping box up there holds', async () => {
    const found = await labels(
      '<div style="overflow:hidden;height:300px"><p style="margin:0">Framed</p></div><div style="overflow:auto;height:80px"><div style="height:200px"></div><button>Listed</button></div>',
    );
    expect(found).not.toContain('"Framed"');
    expect(found).not.toContain('"Listed"');
  });

  it('leaves out what is scrolled past sideways, and a link parked before the page', async () => {
    const found = await labels(
      '<p style="margin:0;width:100px">Left</p><p style="margin:0 0 0 450px;width:100px">Right</p><a href="#" style="position:absolute;left:-9999px">Skip</a><div style="width:1200px;height:1px"></div>',
      'window.scrollTo(300, 0)',
    );
    expect(found).toContain('"Right"');
    expect(found).not.toContain('"Left"');
    expect(found).not.toContain('"Skip"');
  });

  it('leaves a list as far down as it was, though a box in it is shrunk to see what it holds', async () => {
    const card = (name: string) =>
      `<button style="display:block;width:200px;margin:0 0 8px;padding:12px"><span style="display:block;width:64px;height:45px;background:#ccc;border-radius:6px"></span><span style="display:block;height:100px">${name}</span></button>`;
    // The list's top cuts One. WebKit holds what is under its box in place as the box shrinks.
    const screen = await screenOf(
      `<div style="height:40px"></div><div id="list" style="overflow:auto;height:300px"><div style="height:600px"></div>${card('One')}${card('Two')}<div style="height:600px"></div></div>`,
      'list.scrollTop = 620',
    );
    const [one, two] = ['One', 'Two'].map(
      (name) => screen.items.find((i) => i.kind === 'control' && i.label === `"${name}"`)!.box,
    );
    expect(two.y - (one.y + one.h)).toBe(8);
  });

  it('leaves a list inside a pinned panel as far down as it was, though the panel is sized to see what it holds', async () => {
    const screen = await screenOf(
      `<section style="position:fixed;bottom:0;height:200px;display:flex;flex-direction:column;border:1px solid;background:#eee"><p style="margin:0">Head</p><div style="display:flex;flex-direction:column;flex:1;min-height:0;overflow:hidden"><div id="list" style="overflow:auto;flex:1;min-height:0"><div style="height:600px"></div><button style="display:block;width:200px;height:44px">One</button><div style="height:600px"></div></div></div></section>`,
      'list.scrollTop = 580',
      true,
    );
    // The picture the ink is read from shows the button where it was measured, not the list's blank top.
    const one = screen.items.find((i) => i.label === '"One"' && i.kind === 'control');
    expect(one?.ink?.w ?? 0).toBeGreaterThan(15);
  });

  it('leaves a painted list as far down as it was, though it is sized to see what it holds', async () => {
    const row = (name: string) => `<button style="display:block;width:200px;height:44px">${name}</button>`;
    const found = await labels(
      `<p style="margin:0">Head</p><div id="list" style="overflow:auto;height:60px;width:300px;background:#eee;border-radius:8px"><div style="height:600px"></div>${row('One')}${row('Two')}<div style="height:600px"></div></div>`,
      'list.scrollTop = 600',
    );
    expect(found).toContain('"One"');
  });

  it('adds no box for an ancestor that is up there', async () => {
    const screen = await tall(
      '<div style="height:400px;border:1px solid"><div style="height:600px"></div><button>One</button><button>Two</button></div>',
    );
    expect(screen.items.filter((i) => i.kind === 'box' && i.box.y + i.box.h <= 0)).toEqual([]);
  });
});

describe.skipIf(!hasBrowser)('a choice card, in a real browser', () => {
  const card = (inside: string) =>
    `<div style="background:#fff;padding:16px"><label aria-label="Card" style="display:flex;gap:8px;background:#f8f8f8;border-radius:8px;padding:16px">${inside}</label></div>`;
  const edged = async (inside: string) =>
    (await screenOf(card(inside))).items.find((i) => i.label === '"Card"')!.edge !== undefined;

  it('needs no edge round a checkbox and its words', async () => {
    expect(await edged('<input type="checkbox">Open voting first')).toBe(false);
  });

  it('needs none round a radio and its words either', async () => {
    expect(await edged('<input type="radio">Open voting first')).toBe(false);
  });

  it('still needs one round a chip whose checkbox is not drawn', async () => {
    expect(await edged('<input type="checkbox" style="position:absolute;opacity:0">Open voting first')).toBe(true);
  });

  it('still needs one round a bare checkbox', async () => {
    expect(await edged('<input type="checkbox">')).toBe(true);
  });

  it('still judges a border drawn round it', async () => {
    const bordered = card('<input type="checkbox">Open voting first').replace(
      'border-radius:8px',
      'border:1px solid #eee',
    );
    expect((await screenOf(bordered)).items.find((i) => i.label === '"Card"')!.edge).toBeDefined();
  });

  it('still needs one round a text field', async () => {
    expect(await edged('Name <input type="text">')).toBe(true);
  });
});
