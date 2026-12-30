// Opens a page at phone width, takes a 4x screenshot and measures it (ci#250). Items come from the
// page (measure.ts), icon and label ink from pixels. The pictures are evidence, so the page is
// calmed first.

import { readFileSync } from 'node:fs';
import { Worker } from 'node:worker_threads';
import { importFromApp } from '../../lib/app.ts';
import { inkBox, scaleBox } from './ink.ts';
import { limited } from './limit.ts';
import { MEASURE } from './measure.ts';
import { readPng } from './png.ts';
import { INVENTORY, inventoryKey, taken } from './inventory.ts';
import type { Step } from './types.ts';
import type { Entry } from './inventory.ts';
import type { AxeHit, Box, Item, MotionHit, Screen } from './types.ts';
import { launchKillable } from '../../lib/webkit.ts';
import type { BrowserKind } from '../../lib/webkit.ts';
import { must } from '../../lib/must.ts';

/** Device pixels for each CSS pixel: ink is read at 4x so a half pixel is two whole ones. */
export const SCALE = 4;
/** CSS pixels cut round an icon's box when reading its ink. */
export const MARGIN = 2;

/**
 * Whether a modal's layer covers every point of an element, as a sheet does a button behind it. Its
 * size is then no finding. It is scrolled into view first, then every scroll is put back.
 */
const COVERED = `(el) => {
  const scrolls = [];
  for (let p = el.parentNode; p; p = p.parentNode ?? p.host) if (p.nodeType === 1) scrolls.push([p, p.scrollLeft, p.scrollTop]);
  el.scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' });
  const within = (outer, node) => {
    for (; node; node = node.parentNode ?? node.host) if (node === outer) return true;
    return false;
  };
  // A modal's backdrop is beside it, so its parent is its layer, unless the parent is the body (as axe-check.ts).
  const layers = [...document.querySelectorAll('[aria-modal="true"]')]
    .filter((m) => m.getClientRects().length && getComputedStyle(m).visibility !== 'hidden')
    .map((m) => (m.parentElement === document.body ? m : m.parentElement));
  const reaches = (x, y) => {
    let hit = document.elementFromPoint(x, y);
    for (let deep; hit?.shadowRoot && (deep = hit.shadowRoot.elementFromPoint(x, y)) && deep !== hit; ) hit = deep;
    return !hit || !layers.some((layer) => within(layer, hit) && !within(layer, el));
  };
  // Only points on the screen: one still past its edge can't be tapped. With none there, nothing is known.
  let looked = false;
  let reached = false;
  for (const r of el.getClientRects())
    for (let y = r.top + 0.5; y < r.bottom && !reached; y++)
      for (let x = r.left + 0.5; x < r.right && !reached; x++)
        if (x >= 0 && y >= 0 && x < innerWidth && y < innerHeight) {
          looked = true;
          reached = reaches(x, y);
        }
  scrolls.forEach(([p, left, top]) => p.scrollTo({ left, top, behavior: 'instant' }));
  return looked && !reached;
}`;

/**
 * A target axe finds too small is asked again, scrolled to the middle of the screen. Under a bar or
 * past an edge, only the part in view is measured. Every scroll is put back.
 */
const SMALL_IN_THE_CLEAR = `async (el) => {
  const held = [];
  for (let p = el.parentElement; p; p = p.parentElement) held.push([p, p.scrollLeft, p.scrollTop]);
  const x = window.scrollX, y = window.scrollY;
  el.scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' });
  const again = await window.axe.run(el, { runOnly: { type: 'rule', values: ['target-size'] }, rules: { 'target-size': { enabled: true } } });
  for (const [p, left, top] of held) { p.scrollLeft = left; p.scrollTop = top; }
  window.scrollTo({ left: x, top: y, behavior: 'instant' });
  return again.violations.length > 0;
}`;

// Runs inside the page, so it is text (a function sent in would be instrumented by coverage). The
// scan is axe-core's whole rule set with `target-size`, as the visual run's axe-check.ts runs it.
const AXE_RUN = `/* lint-axe */ window.axe.run(document, { elementRef: true, rules: { 'target-size': { enabled: true } } }).then(async (r) => {
  const hits = [];
  // one at a time: axe refuses a run while another is going
  for (const v of r.violations) for (const n of v.nodes) {
    const b = n.element.getBoundingClientRect();
    const box = { x: b.left + window.scrollX, y: b.top + window.scrollY, w: b.width, h: b.height };
    if (v.id === 'target-size' && ((${COVERED})(n.element) || !(await (${SMALL_IN_THE_CLEAR})(n.element)))) continue;
    hits.push({
      rule: v.id,
      help: v.help,
      wcag: v.tags.flatMap((t) => { const m = /^wcag(\\d)(\\d)(\\d+)$/.exec(t); return m ? [m[1] + '.' + m[2] + '.' + m[3]] : []; }),
      target: n.target.join(' '),
      box,
    });
  }
  return hits;
})`;

let axeSource: string | undefined;
/** The app's own axe-core, as page text. An app without it fails loudly rather than skipping the scan. */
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
 * Harder conditions to re-measure a state under (WCAG 1.4.4, 1.4.10, 1.4.12). Applied after its
 * steps, so only user settings differ. Each is page text, as coverage would instrument a function.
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
  // Typed text only: a page opts in by marking entered text (a name, a note) data-lint-input; unmarked, nothing
  // changes.
  'a long name': `(() => {
  document.querySelectorAll('[data-lint-input]').forEach((e) => { e.textContent = 'Wolfeschlegelsteinhausenberger'; });
})()`,
  'a 320px screen': '',
} as const;
export type Condition = keyof typeof STRESS;
/** The width of the screen WCAG 1.4.10 asks content to reflow to. */
export const NARROW = 320;

type Request = { resourceType: () => string; url: () => string };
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

// a sticky bar rides over scrolled content by design, so slices of tall pages are measured with it in place
const UNSTICK =
  "document.querySelectorAll('*').forEach((e) => { if (getComputedStyle(e).position === 'sticky') { e.style.position = 'relative'; e.style.inset = 'auto'; e.setAttribute('data-lint-unstuck', ''); } })";

// the browser anchors scroll when layout above changes, nudging it a pixel or two,
// load-dependently. So anchoring is off for slices, to land exactly where asked.
const NO_ANCHOR =
  "document.head.appendChild(Object.assign(document.createElement('style'), { textContent: '*{overflow-anchor:none!important}' }))";

/**
 * Reads every visible element's transition and finite animation durations before calming turns them
 * to none. Keeps the elements for the measure to place.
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

/**
 * Marks what an animation fades out at its end (confetti, a ring) `data-lint-gone`. Stopping the animation would draw
 * it again, on a page no longer showing it.
 */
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

// wait for images and two frames before judging motion. The minute only ends a hang. BoardGames' shelf
// took just over 7 s for two frames on a CI runner.
export const LOADED = `new Promise((done, fail) => {
  const images = [...document.images].filter((i) => i.loading !== 'lazy' && i.currentSrc);
  const hang = setTimeout(() => {
    const out = images.filter((i) => !i.complete).map((i) => i.currentSrc);
    fail(new Error('the page was still loading after 60 s: ' + (out.join(', ') || 'no frame was drawn')));
  }, 60000);
  const loaded = (i) => i.complete ? 0 : new Promise((r) => {
    i.addEventListener('load', r, { once: true });
    i.addEventListener('error', r, { once: true });
  });
  Promise.all(images.map(loaded)).then(() => requestAnimationFrame(() => requestAnimationFrame(() => {
    clearTimeout(hang);
    done(true);
  })));
})`;

/** Stops what moves (animations, transitions, a caret's blink) and hides focus rings, so a picture is the page at rest. */
export const CALM =
  '*,*::before,*::after{animation:none!important;transition:none!important;caret-color:transparent!important;scroll-behavior:auto!important}*:focus{outline:none!important}[data-lint-gone]:not(#a#b#c),[data-lint-gone] :not(#a#b#c){visibility:hidden!important}';

/**
 * WebKit only, as an iPhone draws with it. From an app, it is the app's own Playwright, matching
 * its screenshots. Outside an app (the CLI), this repo's.
 */
export async function launch(): Promise<Browser> {
  type Kind = BrowserKind<Browser>;
  const mod = (await importFromApp('playwright').catch(() => import('playwright'))) as {
    webkit?: Kind;
    default?: { webkit: Kind };
  };
  const kind = mod.webkit ?? mod.default?.webkit;
  if (!kind) throw new Error("playwright has no webkit: install the app's dependencies");
  return launchKillable(kind);
}

/** Does a step that only types, clicks or goes to an address, and says whether it was one. */
export async function runInput(page: Page, s: Step): Promise<boolean> {
  if ('click' in s) await page.click(s.click);
  else if ('fill' in s) await page.fill(s.fill[0], s.fill[1]);
  else if ('press' in s) await page.keyboard.press(s.press);
  else if ('goto' in s) await page.goto(s.goto);
  else return false;
  return true;
}

/** Does one step on the page. */
async function runStep(page: Page, s: Step): Promise<void> {
  if (await runInput(page, s)) return;
  if ('scroll' in s) await page.evaluate(`window.scrollTo({ top: ${s.scroll}, left: 0, behavior: 'instant' })`);
  else if ('run' in s) await page.evaluate(s.run);
  else if ('slice' in s)
    await page.evaluate(`${NO_ANCHOR}; ${UNSTICK}; window.scrollTo({ top: ${s.slice}, left: 0, behavior: 'instant' })`);
  else if ('wait' in s) await page.locator(s.wait).waitFor();
}

/** Runs the steps that reach a state. */
export async function runSteps(page: Page, steps: readonly Step[], lenient = false): Promise<void> {
  // a control main lacks is found missing quickly, not after the usual 30 seconds
  if (lenient) page.setDefaultTimeout?.(2000);
  for (const s of steps) {
    // a lenient run (main, which lacks the feature's own controls) skips a step whose element is not there
    try {
      await runStep(page, s);
    } catch (error) {
      // main may not have this control: the state is reached as far as it goes
      if (!lenient) throw error;
    }
  }
}

/** Runs the steps, then measures the screen. `picture` false, for tests alone, gives an empty picture and no ink. */
export async function capture(
  url: string,
  steps: readonly Step[],
  {
    width = 402,
    height = 874,
    open = launch,
    scope,
    band = false,
    feature,
    keep = false,
    condition,
    scheme = 'dark',
    axe = true,
    picture = true,
  }: {
    width?: number;
    height?: number;
    open?: () => Promise<Browser>;
    scope?: string;
    band?: boolean;
    feature?: readonly string[];
    keep?: boolean;
    condition?: Condition;
    scheme?: Scheme;
    axe?: boolean;
    picture?: boolean;
  } = {},
): Promise<{ screen: Screen; png: Buffer; shown?: Buffer; pageHeight?: number; scrollY?: number }> {
  return limited(() =>
    captureOne(url, steps, { width, height, open, scope, band, feature, keep, condition, scheme, axe, picture }),
  );
}

// a stream is answered only when it ends, which may be never: it is no data the screen waits for
const STREAMS = new Set(['eventsource', 'websocket', 'ping']);

/**
 * Follows a page's requests. The returned function resolves once all are answered or failed, as measuring
 * mid-load varied with machine load. Ten seconds only end a hang, and throw.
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
      const timedOut = new Promise<never>((_, reject) => {
        hang = setTimeout(() => {
          const urls = [...out].map((r) => r.url()).join(', ');
          reject(new Error(`no answer after 10 s, so the screen can't be measured: ${urls}`));
        }, 10_000);
      });
      const quiet = new Promise<void>((r) => (wake = r));
      await Promise.race([timedOut, quiet]).finally(() => clearTimeout(hang));
    }
  };
}

/**
 * A page scrolled `scrolled` px, measured from the viewport top as pictured. Each item's box, words, word rows,
 * capitals (own and neighbors'), tap area and feature boxes move up in place.
 * The phone view moves with them.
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
  const view = measured.view;
  if (!view) return;
  view.top -= scrolled;
  if (view.bar !== undefined) view.bar -= scrolled;
  view.content = view.content.map((b) => ({ ...b, y: b.y - scrolled }));
}

type CaptureOptions = {
  width: number;
  height: number;
  open: () => Promise<Browser>;
  scope: string | undefined;
  band: boolean;
  feature: readonly string[] | undefined;
  keep: boolean;
  condition: Condition | undefined;
  scheme: Scheme;
  axe: boolean;
  picture: boolean;
};
type Captured = { screen: Screen; png: Buffer; shown?: Buffer; pageHeight?: number; scrollY?: number };

/** The page at the state's address, its steps done. It is marked, calmed and ready to measure. */
async function settled(
  page: Page,
  url: string,
  steps: readonly Step[],
  { width, height, keep, condition, scheme }: CaptureOptions,
) {
  const quiet = answered(page);
  await page.goto(url);
  await runSteps(page, steps);
  await quiet();
  // the coverage gate's reading of this state, taken as its own visit would (inventory.ts)
  if (keep)
    taken.set(
      inventoryKey(url, steps, width, height, { lenient: false, scheme }),
      await page.evaluate<Entry[]>(INVENTORY),
    );
  if (condition && STRESS[condition]) await page.evaluate(STRESS[condition]);
  // self-moving things (an endless reel, confetti) have no place to measure: mark them before
  // calming, so measuring skips them
  await page.evaluate(`${LOADED}.then(() => { ${MARK_MOVING};\n${MARK_GONE};\n${SAMPLE_MOTION}; return true; })`);
  await Promise.all([
    page.addStyleTag({ content: CALM }),
    // glyphs are measured, so the page's fonts are in first (the page says when, no timer)
    page.evaluate('document.fonts.ready.then(() => true)'),
    // The pointer is parked off the page, so nothing hovers.
    page.mouse.move(0, 0),
  ]);
}

/**
 * Where the scope sits in the page, or null without one. A scope is a component: picture and item
 * coordinates start at its corner. So a component mock sits beside the build's component, not the page.
 */
async function cropOf(page: Page, scope: string | undefined) {
  if (!scope) return null;
  const raw = await page.evaluate<CropBox | null>(`(() => { /* lint-crop */
          const e = document.querySelector(${JSON.stringify(scope)});
          if (!e) return null;
          const r = e.getBoundingClientRect();
          return { x: Math.floor(r.left), y: Math.floor(r.top), w: Math.ceil(r.width), h: Math.ceil(r.height), sx: window.scrollX, sy: window.scrollY };
        })()`);
  if (!raw) throw new Error(`nothing matches --scope ${scope}: is the page up?`);
  return seenPart(raw);
}

/** The screen as measured, in the coordinates the picture has, with the accessibility hits. */
async function measured(page: Page, { scope, feature, axe, height }: CaptureOptions) {
  const pageHeight = await page.evaluate<number>('document.documentElement.scrollHeight');
  const found = await page.evaluate<Screen>(
    `(window.__lintScope = ${JSON.stringify(scope ?? '')}, window.__lintFeature = ${JSON.stringify(feature ?? [])}, ${MEASURE})`,
  );
  // not scanned: the screen carries no `axe`, so no check of it is counted
  const hits = axe ? await page.evaluate<AxeHit[]>(`${await axeScript()};\n${AXE_RUN}`) : undefined;
  const crop = await cropOf(page, scope);
  // the picture is the viewport: a page scrolled down has its items' coordinates start at the viewport's top
  const scrolled = crop ? 0 : await page.evaluate<number>('window.scrollY');
  if (scrolled) fromViewportTop(found, scrolled);
  const axeHits = !hits || crop ? hits : shiftHits(hits, 0, scrolled);
  const motion = crop ? (found.motion ?? []) : shiftHits<MotionHit>(found.motion ?? [], 0, scrolled);
  const all = { ...found, ...(axeHits ? { axe: axeHits } : {}), motion };
  return { screen: crop ? cropScreen(all, crop, height) : all, crop, pageHeight, scrolled };
}

type Crop = Awaited<ReturnType<typeof cropOf>>;
type Rows = ReturnType<typeof inkRows> | null;

/** The picture of the screen measured: the viewport, or the scope's or the ink's rows of it. */
async function pictured(page: Page, screen: Screen, { crop, rows, scope }: { crop: Crop; rows: Rows; scope?: string }) {
  // one screen is reviewed: visual review fails shots over 2.4 times their width (ci#247)
  //
  // not fullPage: it re-lays out taller, moving viewport-sized sheets (85svh) off the measured
  // drawing
  const png = await page.screenshot({
    fullPage: false,
    clip: {
      x: rows ? rows.x : (crop?.x ?? 0),
      y: rows ? rows.y : (crop?.y ?? 0),
      width: rows ? rows.w : screen.width,
      height: rows ? rows.h : screen.height,
    },
  });
  // picture and measuring are one screen: a different height puts items on rows the picture
  // lacks, skewing every number
  const want = (rows ? rows.h : screen.height) * SCALE;
  const got = pngHeight(png);
  if (Math.abs(got - want) > 1)
    throw new Error(
      `the picture is ${(want - got) / SCALE}px shorter than the screen it was measured on (${scope ?? 'page'})`,
    );
  return png;
}

/**
 * What a person sees: the component alone, corners on clear, no surrounding page. Only for looking;
 * measuring used the opaque picture.
 */
async function alone(page: Page, screen: Screen, { crop, scope }: { crop: Crop; scope: string }) {
  await page.addStyleTag({
    content: `html,body{background:transparent!important}*{visibility:hidden!important}${scope},${scope} *{visibility:visible!important}`,
  });
  return page.screenshot({
    fullPage: false,
    omitBackground: true,
    clip: { x: crop?.x ?? 0, y: crop?.y ?? 0, width: screen.width, height: screen.height },
  });
}

async function captureOne(url: string, steps: readonly Step[], options: CaptureOptions): Promise<Captured> {
  const { width, height, open, scope, band, scheme, picture } = options;
  const browser = await open();
  // closed as soon as the picture is taken, so its memory is free while the ink is read
  let closed: Promise<void> | undefined;
  const closing = () => (closed ??= browser.close());
  try {
    // dark, as every screen is reviewed (claude-rules/FEATURES.md), unless the state names light
    const page = await browser.newPage({
      viewport: { width, height },
      deviceScaleFactor: SCALE,
      colorScheme: scheme,
    });
    await settled(page, url, steps, options);
    const { screen, crop, pageHeight, scrolled } = await measured(page, options);
    if (!picture) return { screen, png: Buffer.alloc(0), pageHeight, scrollY: scrolled };
    // `band`: only rows where ink is read
    const rows = band && !crop ? inkRows(screen) : null;
    const png = await pictured(page, screen, { crop, rows, scope });
    const shown = scope ? await alone(page, screen, { crop, scope }) : undefined;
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
  // whole CSS pixels (so whole device pixels), a pixel wider each way. Inside the picture, even when
  // every item that draws ink is scrolled off it
  const y = Math.max(0, Math.min(screen.height - 1, Math.floor(top) - 1));
  const end = Math.min(screen.height, Math.ceil(bottom) + 1);
  const x = Math.max(0, Math.min(screen.width - 1, Math.floor(left) - 1));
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
      box: must(screen.items[n]).box,
      ...(it.ink ? { ink: up({ box: it.ink }, at.x, at.y).box } : {}),
    })),
  };
}

// kept between captures: a thread takes about 100 ms to start and load
const inkWorkers: Worker[] = [];

/** A new ink thread, which leaves the idle ones if it ever exits. */
function startInkWorker(): Worker {
  const w = new Worker(new URL('./ink-worker.ts', import.meta.url));
  w.on('exit', () => {
    const idle = inkWorkers.indexOf(w);
    if (idle >= 0) inkWorkers.splice(idle, 1);
  });
  return w;
}

/** `withInk` on a thread of its own: the same function, so the same answer, off the main thread. */
export function inkOnWorker(screen: Screen, png: Buffer): Promise<Screen> {
  return new Promise((resolve, reject) => {
    const w = inkWorkers.pop() ?? startInkWorker();
    const read = (inked: Screen) => {
      w.off('error', failed);
      // idle, it must not keep the process alive
      w.unref();
      inkWorkers.push(w);
      resolve(inked);
    };
    // a thread that threw is gone: it is not kept
    const failed = (error: Error) => {
      w.off('message', read);
      reject(error);
    };
    w.ref();
    w.once('message', read);
    w.once('error', failed);
    w.postMessage({ screen, png: new Uint8Array(png) });
  });
}

/** Where a scoped component sits: its corner and size in the viewport, and the page's scroll. */
export type CropBox = { x: number; y: number; w: number; h: number; sx: number; sy: number };

/**
 * The drawable part of a component: screenshots can't reach above or left of the viewport. A
 * component starting there (a clipped phone frame) is cropped. Otherwise its item rows outrun the
 * picture.
 */
export function seenPart(c: CropBox): CropBox {
  const x = Math.max(0, c.x);
  const y = Math.max(0, c.y);
  return { ...c, x, y, w: c.w - (x - c.x), h: c.h - (y - c.y) };
}

/** The hits centered inside a `w` by `h` picture (the bottom edge is outside, as for items). */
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
 * One component's screen: items move so its corner is 0,0. It is the component's size, at most the
 * viewport's height, as one screen is reviewed.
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
    // a bar is judged where it sits: a component's picture holds only bars inside it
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
          // regions are cut to the picture. A column of 30 cells in a picture of 4 draws only inside; outside ones
          // drop
          features: screen.features.flatMap((f) => {
            const x0 = Math.max(0, f.box.x - c.x - c.sx);
            const y0 = Math.max(0, f.box.y - c.y - c.sy);
            const x1 = Math.min(c.w, f.box.x - c.x - c.sx + f.box.w);
            const y1 = Math.min(h, f.box.y - c.y - c.sy + f.box.h);
            // a region mostly below the picture (next row's 14px) is another part: under a third isn't drawn
            const share = (Math.max(0, x1 - x0) * Math.max(0, y1 - y0)) / (f.box.w * f.box.h);
            return share >= 0.3 ? [{ ...f, box: { x: x0, y: y0, w: x1 - x0, h: y1 - y0 } }] : [];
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
