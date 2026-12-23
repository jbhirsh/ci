// Opens a page at a phone's width, takes a 4x screenshot and measures it (ci#250): the items from
// the page itself (measure.ts) and each icon's or label's ink from the screenshot's pixels. The
// pictures this makes are the lint's evidence, so the page is made calm first: animations and
// transitions off, no caret, no focus ring, the pointer parked off the page.

import { readFileSync } from 'node:fs';
import { Worker } from 'node:worker_threads';
import { importFromApp } from '../../lib/app.ts';
import { inkBox, scaleBox } from './ink.ts';
import { limited } from './limit.ts';
import { MEASURE } from './measure.ts';
import { readPng } from './png.ts';
import { INVENTORY, inventoryKey, taken } from './inventory.ts';
import type { Entry } from './inventory.ts';
import type { AxeHit, Box, Item, MotionHit, Screen } from './types.ts';

/** Device pixels for each CSS pixel: ink is read at 4x so a half pixel is two whole ones. */
export const SCALE = 4;
/** CSS pixels cut round an icon's box when reading its ink. */
const MARGIN = 2;

// Runs inside the page, so it is text (a function sent in would be instrumented by coverage). The
// scan is axe-core's whole rule set with `target-size`, as the visual run's axe-check.ts runs it.
const AXE_RUN = `/* lint-axe */ window.axe.run(document, { elementRef: true, rules: { 'target-size': { enabled: true } } }).then((r) => r.violations.flatMap((v) => v.nodes.map((n) => {
  const b = n.element.getBoundingClientRect();
  return {
    rule: v.id,
    help: v.help,
    wcag: v.tags.flatMap((t) => { const m = /^wcag(\\d)(\\d)(\\d+)$/.exec(t); return m ? [m[1] + '.' + m[2] + '.' + m[3]] : []; }),
    target: n.target.join(' '),
    box: { x: b.left + window.scrollX, y: b.top + window.scrollY, w: b.width, h: b.height },
  };
})))`;

let axeSource: string | undefined;
/** The app's own axe-core, as the text a page runs; an app without it fails loudly rather than skipping the scan. */
async function axeScript(): Promise<string> {
  if (axeSource) return axeSource;
  const mod = (await importFromApp('axe-core').catch(() => {
    throw new Error("the app has no axe-core: add it as a devDependency (ci#317's axe scan)");
  })) as { default: { source: string } };
  return (axeSource = mod.default.source);
}

/** Moves a scan's boxes by the same offset as the items' (a scrolled page, a component's corner). */
function shiftHits<T extends { box: Box }>(hits: readonly T[], dx: number, dy: number): T[] {
  return hits.map((h) => ({ ...h, box: { ...h.box, x: h.box.x - dx, y: h.box.y - dy } }));
}

/**
 * Harder conditions a state is measured under again (WCAG 1.4.4, 1.4.10 and 1.4.12): the page is
 * changed after its steps, so only what the person's settings would change differs. Each is a
 * script run in the page (text, not a function: coverage would instrument a function sent in).
 */
export const STRESS = {
  'text at 200%': `(() => {
  // Every element, not just those holding text: a box sized in em grows with its words, and a field's text is no text node.
  // Not an icon (a wrapper round nothing but its drawing): it is no text, so a person's text size leaves it as it is.
  const icon = (e) => e.childElementCount === 1 && e.firstElementChild.localName === 'svg' && !e.textContent.trim() && !e.matches('button, a, [role=button]');
  const drawing = (e) => e.closest('svg') && icon(e.closest('svg').parentElement);
  const els = [...document.querySelectorAll('body *')].filter((e) => !icon(e) && !drawing(e));
  const sizes = els.map((e) => parseFloat(getComputedStyle(e).fontSize));
  els.forEach((e, i) => e.style.setProperty('font-size', sizes[i] * 2 + 'px', 'important'));
})()`,
  'text spacing (WCAG 1.4.12)': `(() => {
  const s = document.createElement('style');
  s.textContent = '* { line-height: 1.5 !important; letter-spacing: 0.12em !important; word-spacing: 0.16em !important } p { margin-bottom: 2em !important }';
  document.head.append(s);
})()`,
  'text twice as long': `(() => {
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  const nodes = [];
  for (let n = walker.nextNode(); n; n = walker.nextNode()) {
    const t = n.textContent.trim();
    if (t && !['SCRIPT', 'STYLE', 'NOSCRIPT'].includes(n.parentElement.tagName) && t.includes(' ')) nodes.push(n);
  }
  nodes.forEach((n) => { n.textContent = n.textContent.trimEnd() + ' ' + n.textContent.trim(); });
})()`,
  // Typed text only: a page opts in by marking the element that shows what a person entered (a name, a note) data-lint-input; without the mark this run changes nothing.
  'a long name': `(() => {
  document.querySelectorAll('[data-lint-input]').forEach((e) => { e.textContent = 'Wolfeschlegelsteinhausenberger'; });
})()`,
  'a 320px screen': '',
} as const;
export type Condition = keyof typeof STRESS;
/** The width of the screen WCAG 1.4.10 asks content to reflow to. */
export const NARROW = 320;

/** A step to reach a state before capturing it. */
export type Step =
  | { click: string }
  | { fill: [string, string] }
  | { press: string }
  | { wait: string }
  | { goto: string }
  | { scroll: number }
  /** A slice of a tall page: scrolled there with its sticky bars put in their own place (see UNSTICK). */
  | { slice: number }
  /** A script run in the page: for a step that only applies when something is there (nothing to click otherwise). */
  | { run: string };

type Request = { resourceType: () => string };
export type Page = {
  goto: (url: string) => Promise<unknown>;
  setDefaultTimeout?: (ms: number) => void;
  click: (s: string) => Promise<void>;
  fill: (s: string, v: string) => Promise<void>;
  keyboard: { press: (k: string) => Promise<void> };
  locator: (s: string) => { waitFor: () => Promise<void> };
  addStyleTag: (o: { content: string }) => Promise<unknown>;
  mouse: { move: (x: number, y: number) => Promise<void> };
  evaluate: <T>(s: string) => Promise<T>;
  /** The page's network events (`request`, `requestfinished`, `requestfailed`), when the page has them. */
  on?: (event: string, listener: (request: Request) => void) => unknown;
  screenshot: (o: {
    fullPage: boolean;
    clip: { x: number; y: number; width: number; height: number };
    omitBackground?: boolean;
  }) => Promise<Buffer>;
};
/** The page's colour scheme: every screen is reviewed dark, and a state can name light as well. */
export type Scheme = 'dark' | 'light';
export type Browser = {
  newPage: (o: {
    viewport: { width: number; height: number };
    deviceScaleFactor: number;
    colorScheme: Scheme;
  }) => Promise<Page>;
  close: () => Promise<void>;
};

// a sticky bar rides over what scrolls under it, by design: a slice of a tall page is measured with it in its own place
const UNSTICK =
  "document.querySelectorAll('*').forEach((e) => { if (getComputedStyle(e).position === 'sticky') { e.style.position = 'relative'; e.style.inset = 'auto'; } })";

// the browser keeps what is on screen where it is when the layout above it changes, by moving the
// scroll position a pixel or two as the page settles: how far depends on the load the machine is
// under, so a slice is scrolled with that off, to be where it was asked to be every time
const NO_ANCHOR =
  "document.head.appendChild(Object.assign(document.createElement('style'), { textContent: '*{overflow-anchor:none!important}' }))";

/**
 * Reads how long every visible element's transitions and finite animations run, before the page is
 * calmed (the calm turns them all to none), and keeps the elements for the measure to place.
 */
const SAMPLE_MOTION = `window.__lintMotion = [];
document.querySelectorAll('*').forEach((el) => {
  const cs = getComputedStyle(el);
  if (cs.display === 'none' || cs.visibility === 'hidden') return;
  const r = el.getBoundingClientRect();
  if (r.width === 0 || r.height === 0) return;
  // only what the screen shows: below the fold, off to the side and inside a closed <details> are not judged
  if (r.bottom <= 0 || r.top >= innerHeight || r.right <= 0 || r.left >= innerWidth || el.closest('details:not([open])')) return;
  const secs = (v) => v.split(',').map((x) => (x.trim().endsWith('ms') ? parseFloat(x) : parseFloat(x) * 1000));
  const names = (v) => v.split(',').map((x) => x.trim());
  const list = [];
  const props = names(cs.transitionProperty);
  secs(cs.transitionDuration).forEach((ms, i) => { if (ms > 0 && props[i % props.length] !== 'none') list.push({ what: 'transition of ' + props[i % props.length], ms }); });
  const an = names(cs.animationName);
  const reps = names(cs.animationIterationCount);
  secs(cs.animationDuration).forEach((ms, i) => { if (ms > 0 && an[i % an.length] !== 'none' && reps[i % reps.length] !== 'infinite') list.push({ what: 'animation ' + an[i % an.length], ms }); });
  if (list.length) window.__lintMotion.push({ el, list });
});
true`;

/** Marks what is animating for ever, or for a second or more, as `data-lint-moving`. */
const MARK_MOVING =
  "document.getAnimations().forEach((a) => { const t = a.effect && a.effect.target; if (!t || !t.setAttribute || a.playState !== 'running') return; const ti = a.effect.getComputedTiming(); if (ti.iterations === Infinity || ti.activeDuration >= 1000) t.setAttribute('data-lint-moving', ''); })";

/** Marks what an animation ends by fading out (confetti, a burst's ring) as `data-lint-gone`: stopping the animation for the picture would draw it again, over a page that no longer shows it. */
export const MARK_GONE = `document.getAnimations().forEach((a) => {
  const e = a.effect, t = e && e.target;
  // a fading ripple on a pseudo-element says nothing about the element it sits on
  if (!t || !t.setAttribute || e.pseudoElement || a.playState === 'paused') return;
  const ti = e.getComputedTiming();
  if (ti.iterations === Infinity || (ti.fill !== 'forwards' && ti.fill !== 'both')) return;
  // a long wait before fading (a notice that dismisses itself): it is on the screen now
  if (ti.delay >= 1000 && a.currentTime < ti.delay) return;
  const last = Math.ceil(ti.iterations) % 2 === 1;
  const backwards = ti.direction === 'reverse' || (ti.direction === 'alternate' && !last) || (ti.direction === 'alternate-reverse' && last);
  const keys = e.getKeyframes(), end = backwards ? keys[0] : keys[keys.length - 1];
  if (end && end.opacity === '0') t.setAttribute('data-lint-gone', '');
})`;

// the page's pictures are in, and two frames drawn, before anything is judged moving: a hero reel
// that has not started yet (its images still arriving) was measured in one run and left out in the next;
// the ten seconds only end a hang (a picture that never answers)
const LOADED =
  "Promise.race([new Promise((r) => setTimeout(r, 10000)), Promise.all([...document.images].filter((i) => i.loading !== 'lazy' && i.currentSrc).map((i) => i.complete ? 0 : new Promise((r) => { i.addEventListener('load', r, { once: true }); i.addEventListener('error', r, { once: true }); }))).then(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))))]).then(() => true)";

/** Stops what moves (animations, transitions, a caret's blink) and hides focus rings, so a picture is the page at rest. */
export const CALM =
  '*,*::before,*::after{animation:none!important;transition:none!important;caret-color:transparent!important;scroll-behavior:auto!important}*:focus{outline:none!important}[data-lint-gone]:not(#a#b#c),[data-lint-gone] :not(#a#b#c){visibility:hidden!important}';

/**
 * WebKit, only: it is what an iPhone draws, so it is the one browser the lint measures in. The
 * app's own Playwright wherever the lint runs from an app, so its visual run lints with the
 * release and browser that took the screenshots; this repo's only outside an app (the CLI here).
 */
export async function launch(): Promise<Browser> {
  type Kind = { launch: () => Promise<Browser> };
  const mod = (await importFromApp('playwright').catch(() => import('playwright'))) as {
    webkit?: Kind;
    default?: { webkit: Kind };
  };
  const kind = mod.webkit ?? mod.default?.webkit;
  if (!kind) throw new Error("playwright has no webkit: install the app's dependencies");
  return kind.launch();
}

/** Runs the steps that reach a state. */
export async function runSteps(page: Page, steps: readonly Step[], lenient = false): Promise<void> {
  // a control main lacks is found missing quickly, not after the usual 30 seconds
  if (lenient) page.setDefaultTimeout?.(2000);
  for (const s of steps) {
    // a lenient run (main, which lacks the feature's own controls) skips a step whose element is not there
    if (lenient) {
      try {
        await runSteps(page, [s]);
      } catch {
        // main may not have this control: the state is reached as far as it goes
      }
      continue;
    }
    if ('click' in s) await page.click(s.click);
    else if ('fill' in s) await page.fill(s.fill[0], s.fill[1]);
    else if ('press' in s) await page.keyboard.press(s.press);
    else if ('goto' in s) await page.goto(s.goto);
    else if ('scroll' in s) await page.evaluate(`window.scrollTo({ top: ${s.scroll}, left: 0, behavior: 'instant' })`);
    else if ('run' in s) await page.evaluate(s.run);
    else if ('slice' in s)
      await page.evaluate(
        `${NO_ANCHOR}; ${UNSTICK}; window.scrollTo({ top: ${s.slice}, left: 0, behavior: 'instant' })`,
      );
    else await page.locator(s.wait).waitFor();
  }
}

/** Runs the steps, then measures the screen. */
export async function capture(
  url: string,
  steps: readonly Step[],
  width = 402,
  height = 874,
  open: () => Promise<Browser> = launch,
  scope?: string,
  band = false,
  feature?: readonly string[],
  keep = false,
  condition?: Condition,
  scheme: Scheme = 'dark',
): Promise<{ screen: Screen; png: Buffer; shown?: Buffer; pageHeight?: number; scrollY?: number }> {
  return limited(() => captureOne(url, steps, width, height, open, scope, band, feature, keep, condition, scheme));
}

// a stream is answered only when it ends, which may be never: it is no data the screen waits for
const STREAMS = new Set(['eventsource', 'websocket', 'ping']);

/**
 * Follows the requests a page makes. The returned function resolves once every one of them has been answered (or
 * has failed): a screen measured while its data was still on its way differed from the same screen measured after
 * it, and which came first depended on how loaded the machine was. The ten seconds only end a hang.
 */
function answered(page: Page): () => Promise<void> {
  const out = new Set<Request>();
  let wake: (() => void) | undefined;
  const done = (r: Request) => {
    if (out.delete(r) && !out.size) wake?.();
  };
  page.on?.('request', (r) => {
    if (!STREAMS.has(r.resourceType())) out.add(r);
  });
  page.on?.('requestfinished', done);
  page.on?.('requestfailed', done);
  return async () => {
    while (out.size) {
      let hang: ReturnType<typeof setTimeout> | undefined;
      const timedOut = new Promise<true>((r) => (hang = setTimeout(() => r(true), 10_000)));
      const quiet = new Promise<false>((r) => (wake = () => r(false)));
      const gaveUp = await Promise.race([timedOut, quiet]);
      clearTimeout(hang);
      if (gaveUp) return;
    }
  };
}

/**
 * A page scrolled down `scrolled` px measured from the viewport's top, as its picture is taken:
 * each item's box, words, rows of words, the capitals of its own words and of the words beside it and tap area, and each
 * feature's box, moved up in place.
 */
export function fromViewportTop(measured: Screen, scrolled: number): void {
  for (const it of measured.items) {
    it.box = { ...it.box, y: it.box.y - scrolled };
    if (it.textBox) it.textBox = { ...it.textBox, y: it.textBox.y - scrolled };
    if (it.words) it.words = { ...it.words, y: it.words.y - scrolled };
    if (it.beside) it.beside = { ...it.beside, y: it.beside.y - scrolled };
    // the rows of its words and the area that answers a tap are in the same page coordinates
    if (it.caps) it.caps = { top: it.caps.top - scrolled, base: it.caps.base - scrolled };
    if (it.tap) it.tap = { ...it.tap, y: it.tap.y - scrolled };
  }
  for (const f of measured.features ?? []) f.box = { ...f.box, y: f.box.y - scrolled };
}

async function captureOne(
  url: string,
  steps: readonly Step[],
  width: number,
  height: number,
  open: () => Promise<Browser>,
  scope: string | undefined,
  band: boolean,
  feature: readonly string[] | undefined,
  keep: boolean,
  condition: Condition | undefined,
  scheme: Scheme,
): Promise<{ screen: Screen; png: Buffer; shown?: Buffer; pageHeight?: number; scrollY?: number }> {
  const browser = await open();
  // closed as soon as the picture is taken, so its memory is free while the ink is read
  let closed: Promise<void> | undefined;
  const closing = () => (closed ??= browser.close());
  try {
    // dark, as every screen is reviewed (claude-rules/CLAUDE.md), unless the state names light
    const page = await browser.newPage({
      viewport: { width, height },
      deviceScaleFactor: SCALE,
      colorScheme: scheme,
    });
    const quiet = answered(page);
    await page.goto(url);
    await runSteps(page, steps);
    await quiet();
    // the coverage gate's reading of this state, taken as its own visit would (inventory.ts)
    if (keep)
      taken.set(inventoryKey(url, steps, width, height, false, scheme), await page.evaluate<Entry[]>(INVENTORY));
    if (condition && STRESS[condition]) await page.evaluate(STRESS[condition]);
    // what moves on its own (a reel that scrolls for ever, confetti thrown across the screen) has no
    // place to measure: it is marked before the page is calmed, and the measuring leaves it out
    await page.evaluate(LOADED);
    await page.evaluate(MARK_MOVING);
    await page.evaluate(MARK_GONE);
    await page.evaluate(SAMPLE_MOTION);
    await page.addStyleTag({ content: CALM });
    // glyphs are measured, so the page's fonts are in first (the page says when, no timer)
    await page.evaluate('document.fonts.ready.then(() => true)');
    await page.mouse.move(0, 0);
    const pageHeight = await page.evaluate<number>('document.documentElement.scrollHeight');
    const measured = await page.evaluate<Screen>(
      `(window.__lintScope = ${JSON.stringify(scope ?? '')}, window.__lintFeature = ${JSON.stringify(feature ?? [])}, ${MEASURE})`,
    );
    const hits = await page.evaluate<AxeHit[]>(`${await axeScript()};\n${AXE_RUN}`);
    // a scope is a component: the picture and the items' coordinates start at its corner, so a
    // mock of one component is set beside the same component of the build, not beside the page
    const rawCrop = scope
      ? await page.evaluate<CropBox | null>(`(() => { /* lint-crop */
          const e = document.querySelector(${JSON.stringify(scope)});
          if (!e) return null;
          const r = e.getBoundingClientRect();
          return { x: Math.floor(r.left), y: Math.floor(r.top), w: Math.ceil(r.width), h: Math.ceil(r.height), sx: window.scrollX, sy: window.scrollY };
        })()`)
      : null;
    if (scope && !rawCrop) throw new Error(`nothing matches --scope ${scope}: is the page up?`);
    const crop = rawCrop ? seenPart(rawCrop) : null;
    // the picture is the viewport: a page scrolled down has its items' coordinates start at the viewport's top
    const scrolled = crop ? 0 : await page.evaluate<number>('window.scrollY');
    if (scrolled) fromViewportTop(measured, scrolled);
    const found = crop ? hits : shiftHits(hits, 0, scrolled);
    const motion = crop ? (measured.motion ?? []) : shiftHits<MotionHit>(measured.motion ?? [], 0, scrolled);
    const screen = crop
      ? cropScreen({ ...measured, axe: found, motion }, crop, height)
      : { ...measured, axe: found, motion };
    // the page as tall as its content: a screen under review is one screen (visual review fails a
    // shot over 2.4 times its width, ci#247), so the lint is pointed at one screen's state
    // not fullPage: that re-lays the page out taller, so a sheet sized in viewport units (85svh)
    // would be drawn differently from where it was measured
    // `band`: only the rows the ink is read in are taken (a layer opened over a tall page has a few
    // items, and the rest of the page's rows would be drawn, sent and decoded for nothing)
    const rows = band && !crop ? inkRows(screen) : null;
    const png = await page.screenshot({
      fullPage: false,
      clip: {
        x: rows ? rows.x : (crop?.x ?? 0),
        y: rows ? rows.y : (crop?.y ?? 0),
        width: rows ? rows.w : screen.width,
        height: rows ? rows.h : screen.height,
      },
    });
    // the picture and the measuring are one screen: a picture of another height means the items
    // sit at rows the picture lacks, and every number read from it would be off
    const want = (rows ? rows.h : screen.height) * SCALE;
    const got = pngHeight(png);
    if (Math.abs(got - want) > 1)
      throw new Error(
        `the picture is ${(want - got) / SCALE}px shorter than the screen it was measured on (${scope ?? 'page'})`,
      );
    // what a person is shown: the component alone, its own corners on a clear background, with
    // nothing of the page round it. The measuring above used the opaque picture; this is only for looking at.
    let shown: Buffer | undefined;
    if (scope) {
      await page.addStyleTag({
        content: `html,body{background:transparent!important}*{visibility:hidden!important}${scope},${scope} *{visibility:visible!important}`,
      });
      shown = await page.screenshot({
        fullPage: false,
        omitBackground: true,
        clip: { x: crop?.x ?? 0, y: crop?.y ?? 0, width: screen.width, height: screen.height },
      });
    }
    await closing();
    const inked = rows ? await inkInRows(screen, png, rows) : await inkOnWorker(screen, png);
    return { screen: inked, png, shown, pageHeight, scrollY: scrolled };
  } finally {
    await closing();
  }
}

/** The part of the picture that `withInk` reads: every item that draws ink, with its margin. */
export function inkRows(screen: Screen): { x: number; y: number; w: number; h: number } {
  let top = Infinity;
  let bottom = -Infinity;
  let left = Infinity;
  let right = -Infinity;
  for (const it of screen.items) {
    if (!(it as Item & { drawsInk?: boolean }).drawsInk) continue;
    top = Math.min(top, it.box.y - MARGIN);
    bottom = Math.max(bottom, it.box.y + it.box.h + MARGIN);
    left = Math.min(left, it.box.x - MARGIN);
    right = Math.max(right, it.box.x + it.box.w + MARGIN);
  }
  // whole CSS pixels (so whole device pixels), a pixel wider each way, inside the picture
  const y = Math.max(0, Math.floor(top) - 1);
  const end = Math.min(screen.height, Math.ceil(bottom) + 1);
  const x = Math.max(0, Math.floor(left) - 1);
  const xEnd = Math.min(screen.width, Math.ceil(right) + 1);
  return top > bottom ? { x: 0, y: 0, w: 1, h: 1 } : { x, y, w: Math.max(1, xEnd - x), h: Math.max(1, end - y) };
}

/** Reads the ink from a picture that starts `x` and `y` CSS pixels into the screen. */
async function inkInRows(screen: Screen, png: Buffer, at: { x: number; y: number }): Promise<Screen> {
  const up = <T extends { box: Box }>(it: T, dx: number, dy: number): T => ({
    ...it,
    box: { ...it.box, x: it.box.x + dx, y: it.box.y + dy },
  });
  const shifted = { ...screen, items: screen.items.map((it) => up(it, -at.x, -at.y)) };
  const read = await inkOnWorker(shifted, png);
  return {
    ...read,
    items: read.items.map((it, n) => ({
      ...it,
      box: screen.items[n].box,
      ...(it.ink ? { ink: up({ box: it.ink }, at.x, at.y).box } : {}),
    })),
  };
}

/** `withInk` on a thread of its own: the same function, so the same answer, off the main thread. */
function inkOnWorker(screen: Screen, png: Buffer): Promise<Screen> {
  return new Promise((resolve, reject) => {
    const w = new Worker(new URL('./ink-worker.ts', import.meta.url), {
      workerData: { screen, png: new Uint8Array(png) },
    });
    w.once('message', resolve);
    w.once('error', reject);
  });
}

/** Where a scoped component sits: its corner and size in the viewport, and the page's scroll. */
export type CropBox = { x: number; y: number; w: number; h: number; sx: number; sy: number };

/**
 * The part of a component the browser can draw: a screenshot cannot reach above or left of the
 * viewport, so a component that starts there (a phone frame cut by the top edge) is cropped to
 * the part inside it. Otherwise its items count rows the picture does not have, and the picture
 * comes out shorter than the screen it was measured on.
 */
export function seenPart(c: CropBox): CropBox {
  const x = Math.max(0, c.x);
  const y = Math.max(0, c.y);
  return { ...c, x, y, w: c.w - (x - c.x), h: c.h - (y - c.y) };
}

/** The hits whose centre is inside a picture `w` wide and `h` tall (the bottom edge is outside, as for items). */
export function hitsInside<T extends { box: { x: number; y: number; w: number; h: number } }>(
  hits: T[],
  w: number,
  h: number,
): T[] {
  return hits.filter(
    (a) =>
      a.box.x + a.box.w / 2 >= 0 &&
      a.box.x + a.box.w / 2 <= w &&
      a.box.y + a.box.h / 2 >= 0 &&
      a.box.y + a.box.h / 2 < h,
  );
}

/**
 * The screen of one component: its items move so the component's corner is 0,0, and the screen is
 * as big as the component (as tall as the viewport shows of it, one screen being what is reviewed).
 */
export function cropScreen(screen: Screen, c0: CropBox, viewportHeight: number): Screen {
  const c = seenPart(c0);
  const h = Math.min(c.h, Math.max(0, viewportHeight - c.y));
  const items = screen.items
    .map((it): Item => ({
      ...it,
      box: { ...it.box, x: it.box.x - c.x - c.sx, y: it.box.y - c.y - c.sy },
      ...(it.textBox ? { textBox: { ...it.textBox, x: it.textBox.x - c.x - c.sx, y: it.textBox.y - c.y - c.sy } } : {}),
      ...(it.caps ? { caps: { top: it.caps.top - c.y - c.sy, base: it.caps.base - c.y - c.sy } } : {}),
      ...(it.tap ? { tap: { ...it.tap, x: it.tap.x - c.x - c.sx, y: it.tap.y - c.y - c.sy } } : {}),
      ...(it.words ? { words: { ...it.words, x: it.words.x - c.x - c.sx, y: it.words.y - c.y - c.sy } } : {}),
      ...(it.beside ? { beside: { ...it.beside, x: it.beside.x - c.x - c.sx, y: it.beside.y - c.y - c.sy } } : {}),
    }))
    .filter(
      (it) =>
        it.box.x >= -1 &&
        it.box.x + it.box.w <= c.w + 1 + (it.kind === 'box' ? c.w : 0) &&
        it.box.y >= -1 &&
        it.box.y < h &&
        (it.kind === 'box' || it.box.y + it.box.h <= h),
    );
  return {
    width: c.w,
    height: h,
    items,
    viewport: screen.viewport ?? screen.width,
    ...(screen.axe
      ? // what axe found in the component, with its corner as 0,0
        { axe: hitsInside(shiftHits(screen.axe, c.x + c.sx, c.y + c.sy), c.w, h) }
      : {}),
    ...(screen.motion ? { motion: hitsInside(shiftHits(screen.motion, c.x + c.sx, c.y + c.sy), c.w, h) } : {}),
    ...(screen.names ? { names: screen.names } : {}),
    ...(screen.tops ? { tops: screen.tops } : {}),
    ...(screen.marked ? { marked: true } : {}),
    // a bar is judged where it is on the page: a component's own picture holds only the bars that lie inside it
    ...(screen.bars
      ? {
          bars: screen.bars.flatMap((b) => {
            const x = b.box.x - c.x - c.sx;
            const y = b.box.y - c.y - c.sy;
            return x >= 0 && y >= 0 && x + b.box.w <= c.w && y + b.box.h <= h
              ? [{ ...b, box: { ...b.box, x, y } }]
              : [];
          }),
        }
      : {}),
    ...(screen.features
      ? {
          // each region is cut to the picture: one that runs past its edge (a column of 30 cells in a picture of 4) is drawn only where the picture is, and one wholly outside it is dropped
          features: screen.features.flatMap((f) => {
            const x0 = Math.max(0, f.box.x - c.x - c.sx);
            const y0 = Math.max(0, f.box.y - c.y - c.sy);
            const x1 = Math.min(c.w, f.box.x - c.x - c.sx + f.box.w);
            const y1 = Math.min(h, f.box.y - c.y - c.sy + f.box.h);
            // a sliver of a region that mostly lies below the picture (the next row's cell showing 14px) is another part, not this one: under a third of it is not drawn
            const share = ((x1 - x0) * (y1 - y0)) / (f.box.w * f.box.h);
            return x1 - x0 > 0 && y1 - y0 > 0 && share >= 0.3
              ? [{ ...f, box: { x: x0, y: y0, w: x1 - x0, h: y1 - y0 } }]
              : [];
          }),
        }
      : {}),
  };
}

/** Adds each item's ink, read from the screenshot's own pixels (`scale` device pixels to a CSS pixel). */
export function withInk(screen: Screen, png: Buffer, scale: number = SCALE): Screen {
  const image = readPng(png);
  const items = screen.items.map((it): Item => {
    const drawn = it as Item & { drawsInk?: boolean; inkInset?: number; faint?: boolean };
    if (!drawn.drawsInk) return it;
    // a margin round the glyph, so the background is sampled outside it (an icon reaching its corner)
    const m = drawn.inkInset ? 0 : MARGIN;
    const b = it.box;
    const region = scaleBox({ x: b.x - m, y: b.y - m, w: b.w + 2 * m, h: b.h + 2 * m }, scale);
    const ink = inkBox(image, region, (drawn.inkInset ?? 0) * scale);
    const rest: Partial<typeof drawn> = { ...drawn };
    delete rest.drawsInk;
    delete rest.inkInset;
    delete rest.faint;
    if (drawn.faint) return { ...(rest as Item), ink: it.box };
    return { ...(rest as Item), ink: ink ? scaleBox(ink, 1 / scale) : null };
  });
  return { ...screen, items };
}

/** Reads a steps file an agent wrote. */
export function stepsOf(file: string): Step[] {
  const v = JSON.parse(readFileSync(file, 'utf8')) as unknown;
  if (!Array.isArray(v)) throw new Error(`${file}: expected a list of steps`);
  return v as Step[];
}

/** A PNG's height in device pixels, from its header. */
export function pngHeight(png: Buffer): number {
  return png.readUInt32BE(20);
}
