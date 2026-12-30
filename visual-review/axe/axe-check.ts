// The app's accessibility scan in real WebKit (ci#317), then the keyboard walk (keys-check.ts). jbhirsh/ci's sync
// copies this file into each web app's tests: edit it in jbhirsh/ci, never in an app.
//
//   import { test } from './fixtures';
//   import { axeAfterEach } from './axe-check';   // also runs keys-check.ts beside it: the keyboard walk
//   axeAfterEach(test);
//
// A test is scanned as it ends, so each visual state is its own test.

import axe from 'axe-core';
import type { Page } from '@playwright/test';
import { describeProblems, keyboardProblems } from './keys-check.ts';

/** One element axe found a rule broken on. */
type Offender = { target: string; summary: string };
/** One broken rule, with where the standard asks for it. */
export type Violation = {
  rule: string;
  impact: string;
  wcag: string[];
  help: string;
  offenders: Offender[];
};

/** axe's `wcag143` tag as "1.4.3". Tags that don't name a criterion (`wcag2a`, `cat.aria`) give null. */
export function criterion(tag: string): string | null {
  const m = /^wcag(\d)(\d)(\d+)$/.exec(tag);
  return m ? `${m[1]}.${m[2]}.${m[3]}` : null;
}

// These run inside the page as text: a function sent in would carry coverage and mutation
// instrumentation the page lacks.
const SETTLE = `Promise.all(document.getAnimations().filter((a) => a.effect?.getComputedTiming().iterations !== Infinity).map((a) => a.finished.catch(() => undefined)))`;
const UNSTICK = `window.__axeStuck = [...document.querySelectorAll('*')].filter((e) => getComputedStyle(e).position === 'sticky').map((e) => {
  const was = [e, e.style.getPropertyValue('position'), e.style.getPropertyPriority('position'), e.hasAttribute('style')];
  e.style.position = 'static';
  return was;
})`;
// Puts back only what UNSTICK set, for a generated shot. Its later checks would otherwise judge another page.
const RESTICK = `window.__axeStuck?.forEach(([e, value, priority, styled]) => {
  e.style.setProperty('position', value, priority);
  if (!styled && !e.getAttribute('style')) e.removeAttribute('style');
})`;
/**
 * axe's WCAG A, AA and best-practice rules, plus `target-size` (WCAG 2.5.8's 24px floor). Never
 * switch a rule off here: mark wrong findings in the app, with an owner-approved reason.
 */
const RUN = `window.axe.run(document, { elementRef: true, rules: { 'target-size': { enabled: true } } }).then((r) => {
  // Behind an open modal nothing can be tapped, yet axe still sizes it against what overlaps it
  // there. Such a finding is dropped only when the modal's layer is what a tap on the target hits.
  const within = (outer, node) => {
    for (; node; node = node.parentNode ?? node.host) if (node === outer) return true;
    return false;
  };
  const hitAt = (x, y) => {
    let hit = document.elementFromPoint(x, y);
    for (let deep; hit?.shadowRoot && (deep = hit.shadowRoot.elementFromPoint(x, y)) && deep !== hit; ) hit = deep;
    return hit;
  };
  // A modal's backdrop is beside it, so its parent is its layer, unless the parent is the body.
  const layers = [...document.querySelectorAll('[aria-modal="true"]')]
    .filter((m) => m.getClientRects().length && getComputedStyle(m).visibility !== 'hidden')
    .map((m) => (m.parentElement === document.body ? m : m.parentElement));
  const behind = (el) => {
    if (!el) return false;
    const box = el.getBoundingClientRect();
    const hit = hitAt(box.x + box.width / 2, box.y + box.height / 2);
    // Off screen nothing is hit: the finding stays.
    return !!hit && !within(el, hit) && layers.some((layer) => within(layer, hit) && !within(layer, el));
  };
  return r.violations.map((v) => ({
    rule: v.id,
    impact: v.impact ?? 'unknown',
    tags: v.tags,
    help: v.help,
    offenders: v.nodes
      .filter((n) => v.id !== 'target-size' || !behind(n.element))
      .map((n) => ({ target: n.target.join(' '), summary: (n.failureSummary ?? '').split('\\n').slice(1, 2).join('').trim() })),
  })).filter((v) => v.offenders.length);
})`;

/** Makes the page hold still, so axe measures what a person sees at rest. */
async function steady(page: Page): Promise<void> {
  // A paused page clock would hold axe's timers for ever. Only for pages with Playwright's clock:
  // resume() otherwise installs one for later loads, reading 1970 (ci#400).
  if (await page.evaluate("'__pwClock' in window")) await page.clock.resume();
  // Smooth scrolling once made axe read a line mid-glide.
  await page.addStyleTag({ content: 'html { scroll-behavior: auto !important; }' });
  await page.evaluate(SETTLE);
  // A sticky bar covers scrolled-to content, which axe reads as a hidden control. At rest it overlaps
  // nothing.
  await page.evaluate(UNSTICK);
}

/**
 * Runs axe's whole rule set on the page; top frame only. Sticky bars stay in the flow afterwards,
 * as a test's layout lint judges it. `restick` puts them back for a generated shot's later checks.
 */
export async function axeViolations(page: Page, { restick = false } = {}): Promise<Violation[]> {
  let raw: (Omit<Violation, 'wcag'> & { tags: string[] })[];
  try {
    await steady(page);
    await page.addScriptTag({ content: axe.source });
    raw = await page.evaluate<NonNullable<typeof raw>>(RUN);
  } finally {
    if (restick) await page.evaluate(RESTICK);
  }
  return raw.map(({ tags, ...v }) => ({ ...v, wcag: tags.flatMap((t) => criterion(t) ?? []) }));
}

/** A scan's findings as the text a failing test shows: each rule once, then its elements. */
export function describeViolations(found: readonly Violation[]): string {
  return found
    .map((v) => {
      const std = v.wcag.length ? `WCAG ${v.wcag.join(', ')}` : 'best practice';
      const lines = v.offenders.map((o) => `    ${o.target}${o.summary ? ` — ${o.summary}` : ''}`);
      return `${v.rule} (${v.impact}, ${std}): ${v.help}\n${lines.join('\n')}`;
    })
    .join('\n');
}

/** The part of Playwright's `test` this file needs: its afterEach, which also gets the test's info. */
type TestInfo = {
  status?: string;
  expectedStatus: string;
  timeout: number;
  setTimeout: (ms: number) => void;
  /** What the hooks have added to the test's limit (layout-check.ts adds to it too). */
  hookTime?: number;
  annotations?: readonly { type: string }[];
};
export type AxeTest = {
  afterEach: (hook: (fixtures: { page: Page }, info: TestInfo) => Promise<void>) => void;
};

/** What the keyboard walk may take, added to the test's own time. */
const KEYS_TIME = 90_000;

/** Gives the test `ms` more, on top of what other hooks gave it. */
function addTime(info: TestInfo, ms: number): void {
  // info.timeout doesn't change after a hook's setTimeout. So each hook counts its extra
  // on the shared info, or one would replace another's.
  info.hookTime = (info.hookTime ?? 0) + ms;
  info.setTimeout(info.timeout + info.hookTime);
}

/**
 * Scans every page this file's tests end on (axe, then the keyboard walk), failing on violations. Call once, at the
 * spec's top.
 */
export function axeAfterEach(test: AxeTest): void {
  test.afterEach(async ({ page }, info) => {
    // A failed or timed-out test reports that; its page may be gone, and a scan error would hide
    // the cause.
    if (info.status !== info.expectedStatus) return;
    const found = await axeViolations(page);
    if (found.length) {
      const list = describeViolations(found);
      throw new Error(`axe found ${found.length} broken rule(s):\n${list}`);
    }
    // the keyboard walk tabs through the page, longer than the test was timed for, so it gets extra
    // time
    addTime(info, KEYS_TIME);
    // An app's test annotates `keys-walked-in` when another test walks its long lists whole, and names
    // that test in the description. It then walks three items of each.
    const fewRepeats = info.annotations?.some((a) => a.type === 'keys-walked-in') ?? false;
    const stuck = await keyboardProblems(page, { fewRepeats });
    if (stuck.length) {
      const list = describeProblems(stuck);
      throw new Error(`the keyboard walk found ${stuck.length} problem(s):\n${list}`);
    }
  });
}
