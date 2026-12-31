// The layout lint on screens an app's visual run reaches (ci#317). layout-check.ts calls this after
// each screenshot, from the ci checkout in LAYOUT_LINT.

import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { failed, printed } from './report.ts';
import { FREEZE } from './snapshot.ts';
import { gate } from './passed.ts';
import { liveStress } from './live.ts';
import type { LivePage } from './live.ts';
import { lintState } from './state.ts';
import { present } from '../../lib/must.ts';
import { crashLine } from '../../visual-coverage/progress.ts';

/** What this needs of Playwright's page: scripts run in it, its size, and a picture of it (live.ts). */
export type VisualPage = LivePage;

/** A picture from another origin, the nth of the page's, by the address it was drawn from. */
type Foreign = { n: number; src: string };

/**
 * The frozen page, with same-origin pictures (img src, style url()) fetched in the test page and
 * inlined as data. Also lists cross-origin picture addresses, unfetchable, whose responses
 * layout-check.ts keeps.
 */
export const FROZEN = `(async () => {
  // where the page and each box in it are scrolled to goes into the copy, which opens at the top (RESCROLLED)
  const marked = [...document.querySelectorAll('*')].filter((e) => e.scrollLeft || e.scrollTop);
  marked.forEach((e) => e.setAttribute('data-lint-scroll', e.scrollLeft + ' ' + e.scrollTop));
  let html;
  try { html = await ${FREEZE}; } finally { marked.forEach((e) => e.removeAttribute('data-lint-scroll')); }
  const doc = new DOMParser().parseFromString(html, 'text/html');
  const cache = new Map();
  const dataOf = (src) => {
    const url = new URL(src, location.href);
    if (url.origin !== location.origin) return Promise.resolve(null);
    if (!cache.has(url.href))
      cache.set(url.href, fetch(url.href).then((r) => (r.ok ? r.blob() : null)).then((b) => b && new Promise((done) => {
        const reader = new FileReader();
        reader.onload = () => done(reader.result);
        reader.readAsDataURL(b);
      })).catch(() => null));
    return cache.get(url.href);
  };
  const live = [...document.images];
  const foreign = [];
  for (const [n, img] of [...doc.images].entries()) {
    const src = img.getAttribute('src');
    if (!src) continue;
    const data = await dataOf(src);
    if (data) { img.setAttribute('src', data); img.removeAttribute('srcset'); continue; }
    const shown = live[n];
    if (shown && shown.complete && shown.naturalWidth > 0) foreign.push({ n, src: shown.currentSrc || new URL(src, location.href).href });
  }
  for (const el of doc.querySelectorAll('[style*="url("]')) {
    let style = el.getAttribute('style');
    for (const m of [...style.matchAll(/url\\((['"]?)([^)'"]+)\\1\\)/g)]) {
      const data = await dataOf(m[2]);
      if (data) style = style.split(m[2]).join(data);
    }
    el.setAttribute('style', style);
  }
  return { html: '<!doctype html>' + doc.documentElement.outerHTML, foreign };
})()`;

/** The frozen page scrolled where the test's page was, outermost box first, so the screen measured is the one shot. */
export const RESCROLLED = `document.querySelectorAll('[data-lint-scroll]').forEach((e) => {
  const [left, top] = e.getAttribute('data-lint-scroll').split(' ').map(Number);
  e.scrollTo({ left, top, behavior: 'instant' });
})`;

/**
 * Puts the pictures into the frozen page, each in place of its img's source. The lint's fresh
 * browser lacks the test's page.route stand-ins.
 */
const withPictures = (html: string, pictures: Record<number, string>) =>
  `((html, pictures) => {
  const doc = new DOMParser().parseFromString(html, 'text/html');
  [...doc.images].forEach((img, n) => { if (pictures[n]) { img.setAttribute('src', pictures[n]); img.removeAttribute('srcset'); } });
  return '<!doctype html>' + doc.documentElement.outerHTML;
})(${JSON.stringify(html)}, ${JSON.stringify(pictures)})`;

/** A picture's bytes as the test's page received them, with their type, or undefined when it never did. */
export type Received = (url: string) => Promise<{ body: Buffer; type: string } | undefined>;

/**
 * The page as one file that draws offline: own pictures fetched again in-page, others from
 * already-received responses.
 */
export async function frozenPage(page: VisualPage, received: Received): Promise<string> {
  const { html, foreign } = await page.evaluate<{ html: string; foreign: Foreign[] }>(FROZEN);
  const pictures: Record<number, string> = {};
  for (const f of foreign) {
    const got = await received(f.src);
    if (got) pictures[f.n] = `data:${got.type};base64,${got.body.toString('base64')}`;
  }
  return Object.keys(pictures).length ? page.evaluate<string>(withPictures(html, pictures)) : html;
}

/** A test's title as a state name the lint takes: letters, digits, - and _. */
export const stateName = (title: string) =>
  title
    .replace(/[^\w-]+/g, '-')
    .replace(/^-+|(?<!-)-+$/g, '')
    .slice(0, 80) || 'state';

/** The widest screen that is a phone's: the newest iPhones are 402 to 440px. */
const PHONE_MAX = 500;

/**
 * Marks the bars axe-check.ts left unstuck on a test's final page. The spacing rules then still
 * read them as bars.
 */
export const MARK_UNSTUCK = `document.querySelectorAll('[style]').forEach((e) => { if (e.style.position === 'static') e.setAttribute('data-lint-unstuck', ''); })`;

async function lintScreen(
  page: VisualPage,
  title: string,
  out: string,
  // The apps' layout-check.ts passes this by position: keep it the fourth.
  received: Received,
  {
    linting = lintState,
    stressing = liveStress,
    gating = gate,
  }: { linting?: typeof lintState; stressing?: typeof liveStress; gating?: typeof gate } = {},
): Promise<string | null> {
  const name = stateName(title);
  mkdirSync(out, { recursive: true });
  const file = path.join(out, `${name}.html`);
  await page.evaluate(MARK_UNSTUCK);
  const html = await frozenPage(page, received);
  writeFileSync(file, html);
  const size = page.viewportSize() ?? { width: 402, height: 874 };
  const dark = await page.evaluate<boolean>("matchMedia('(prefers-color-scheme: dark)').matches");
  const known = gating();
  const key = known?.key({ html, ...size, dark });
  if (key && present(known).passed(key)) {
    present(known).record('skipped', key);
    return null;
  }
  // a desktop's screen is held to every rule but axe's (below), and to none of the harder conditions
  const wide = size.width > PHONE_MAX;
  // after the copy is frozen, so the conditions (and their undoing) never reach it
  const stress = wide ? [] : await stressing(page);
  const result = await linting({
    name,
    out,
    url: file,
    steps: [{ run: RESCROLLED }],
    width: size.width,
    height: size.height,
    stress,
    // Both apps' axe-check.ts scans every desktop screen this lints, by the same rules, with sticky bars
    // unstuck. A phone's is still scanned here.
    ...(wide ? { axe: false } : {}),
    ...(dark ? {} : { scheme: 'light' as const }),
  });
  // naming components only matters for a review page's mock parts, so unreviewed built screens
  // aren't held to it
  const findings = result.findings.filter((f) => f.rule !== 'components');
  if (failed(findings)) return printed(findings, result.checked);
  if (key) present(known).record('passed', key);
  return null;
}

/**
 * Lints a visual test's final screen into `out`. Returns the printed findings, else null. A screen
 * main passed is skipped (passed.ts). A crash is said, to stop the run (progress.ts).
 */
export async function lintVisualState(...args: Parameters<typeof lintScreen>): Promise<string | null> {
  try {
    return await lintScreen(...args);
  } catch (error) {
    const crash = crashLine(args[1], error);
    if (crash) console.log(crash);
    throw error;
  }
}
