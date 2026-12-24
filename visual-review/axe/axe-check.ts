// The app's accessibility scan in real WebKit (ci#317), then the keyboard walk (keys-check.ts). jbhirsh/ci's sync puts this one file into
// each web app's test folder (sync/manifest.json): edit it here, never there. It runs axe-core's whole rule set (the WCAG
// A and AA rules and axe's best-practice rules, plus `target-size`, WCAG 2.5.8's 24px floor, which axe
// leaves off unless it is named) on the page a visual test ends on, so every state the
// visual run already opens is scanned in its own theme and viewport, and fails that test with every
// violation: the rule, its WCAG criterion, and the elements. A rule is never switched off here; a
// wrong finding on one element is marked in the app's code, with a reason the owner approved.
//
//   import { test } from './fixtures';
//   import { axeAfterEach } from './axe-check';   // also runs keys-check.ts beside it: the keyboard walk
//   axeAfterEach(test);
//
// A test is scanned in the state it ends on: a test that shoots several states scans the last, so
// each visual state is its own test. Only the top frame is scanned (no scenario uses an iframe).
//
// `axe-core` is the app's own package (a direct devDependency), so ci and the app never disagree on a
// version. The scan runs in afterEach, after the test's screenshot, so a failing scan never stops the
// shots the visual run uploads. It makes the page steady first: a paused clock is resumed (axe runs on
// timers of its own), smooth scrolling is turned off (axe scrolls what it measures and read a line
// mid-glide), running animations finish, and sticky bars go back to their place in the page.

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

// Both run inside the page, so each is an expression as text: a function sent into the page would
// be run through coverage and mutation instrumentation that the page does not have.
const SETTLE = `Promise.all(document.getAnimations().filter((a) => a.effect?.getComputedTiming().iterations !== Infinity).map((a) => a.finished.catch(() => undefined)))`;
const UNSTICK = `document.querySelectorAll('*').forEach((e) => { if (getComputedStyle(e).position === 'sticky') e.style.position = 'static'; })`;
const RUN = `window.axe.run(document, { rules: { 'target-size': { enabled: true } } }).then((r) => r.violations.map((v) => ({
  rule: v.id,
  impact: v.impact ?? 'unknown',
  tags: v.tags,
  help: v.help,
  offenders: v.nodes.map((n) => ({ target: n.target.join(' '), summary: (n.failureSummary ?? '').split('\\n').slice(1, 2).join('').trim() })),
})))`;

/** Makes the page hold still, so axe measures what a person sees at rest. */
async function steady(page: Page): Promise<void> {
  // A test that paused the page's clock (the timers) would hold axe's own timers for ever. Only a page
  // that has Playwright's clock: resume() installs one on a page without, for every later load of its
  // context, which then reads 1970 (the generated shots scan one page many times, ci#400).
  if (await page.evaluate("'__pwClock' in window")) await page.clock.resume();
  await page.addStyleTag({ content: 'html { scroll-behavior: auto !important; }' });
  await page.evaluate(SETTLE);
  // A sticky bar sits over whatever the state was scrolled to, and axe reads that as a control hidden
  // under it; at rest in the page the bar overlaps nothing.
  await page.evaluate(UNSTICK);
}

/** Runs axe's whole rule set on the page as it is, and returns what it found. */
export async function axeViolations(page: Page): Promise<Violation[]> {
  await steady(page);
  await page.addScriptTag({ content: axe.source });
  const raw = (await page.evaluate(RUN)) as (Omit<Violation, 'wcag'> & { tags: string[] })[];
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
};
export type AxeTest = {
  afterEach: (hook: (fixtures: { page: Page }, info: TestInfo) => Promise<void>) => void;
};

/** What the keyboard walk may take, added to the test's own time. */
const KEYS_TIME = 90_000;

/** Gives the test `ms` more, on top of what other hooks gave it. */
function addTime(info: TestInfo, ms: number): void {
  // Playwright's info.timeout keeps the test's own limit after a hook's setTimeout, so hooks that each
  // add to it would replace each other's extra: each counts what it adds on the info they share.
  info.hookTime = (info.hookTime ?? 0) + ms;
  info.setTimeout(info.timeout + info.hookTime);
}

/**
 * Scans the page every test in this file ends on (axe, then the keyboard walk), and fails the test on any violation.
 * Call it once, at the top of the spec file.
 */
export function axeAfterEach(test: AxeTest): void {
  test.afterEach(async ({ page }, info) => {
    // A test that already failed (or timed out) reports that; its page may be gone, and a scan's
    // error on top would hide the real one.
    if (info.status !== info.expectedStatus) return;
    const found = await axeViolations(page);
    if (found.length) {
      const list = describeViolations(found);
      throw new Error(`axe found ${found.length} broken rule(s):\n${list}`);
    }
    // the keyboard walk presses Tab through the page, which takes longer than the test the page was
    // built for was given: it gets its own allowance, on top of the test's
    addTime(info, KEYS_TIME);
    const stuck = await keyboardProblems(page);
    if (stuck.length) {
      const list = describeProblems(stuck);
      throw new Error(`the keyboard walk found ${stuck.length} problem(s):\n${list}`);
    }
  });
}
