// The layout lint on the screens an app's visual run already reaches (ci#317). layout-check.ts,
// which jbhirsh/ci's sync puts into each web app's test folder beside axe-check.ts, calls this
// after each visual test's screenshot, from a ci checkout the app's job names in LAYOUT_LINT.
//
// The test's page is frozen as one html file (snapshot.ts's FREEZE: every stylesheet inlined, no
// scripts), with its same-origin pictures put in as data, because the test's stand-ins for them
// (page.route) belong to its own page and the lint captures in a fresh browser of its own. That
// file is then linted as `run` lints a state: at the test's own size and theme, then again under
// every harder condition (STRESS: 200% text, wider spacing, text twice as long, a long typed name,
// a 320px screen). A finding that is not a marked exception (`data-lint-ok`) fails the test.

import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { failed, printed } from './report.ts';
import { FREEZE } from './snapshot.ts';
import { liveStress } from './live.ts';
import type { LivePage } from './live.ts';
import { lintState } from './state.ts';

/** What this needs of Playwright's page: scripts run in it, its size, and a picture of it (live.ts). */
export type VisualPage = LivePage;

/** A picture from another origin, the nth of the page's, by the address it was drawn from. */
export type Foreign = { n: number; src: string };

/**
 * The page frozen, with every same-origin picture (an img's src, a url() in a style attribute)
 * fetched in the test's own page, where its stand-ins answer, and written in as a data address;
 * and the address of each picture from another origin, which can't be fetched across origins:
 * its bytes are the response the test's page already had (layout-check.ts keeps them).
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

/** Puts the pictures into the frozen page, each in place of its img's source. */
const withPictures = (html: string, pictures: Record<number, string>) =>
  `((html, pictures) => {
  const doc = new DOMParser().parseFromString(html, 'text/html');
  [...doc.images].forEach((img, n) => { if (pictures[n]) { img.setAttribute('src', pictures[n]); img.removeAttribute('srcset'); } });
  return '<!doctype html>' + doc.documentElement.outerHTML;
})(${JSON.stringify(html)}, ${JSON.stringify(pictures)})`;

/** A picture's bytes as the test's page received them, with their type, or undefined when it never did. */
export type Received = (url: string) => Promise<{ body: Buffer; type: string } | undefined>;

/**
 * The page as one file that draws without the network: its own pictures fetched again in the page,
 * the others from the responses the page already received.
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
    .replace(/^-+|-+$/g, '')
    .slice(0, 80) || 'state';

/** The widest screen that is a phone's: the newest iPhones are 402 to 440px. */
const PHONE_MAX = 500;
/** What a desktop's screens are held to; the rest still have findings that are design choices for the owner. */
const DESKTOP_RULES: ReadonlySet<string> = new Set(['early-wrap']);

/**
 * Lints the screen a visual test ended on, writing the frozen page, the pictures and the result to
 * `out`. The screen as it stands is read from the frozen copy; the harder conditions are measured
 * on the test's own page, where its scripts answer them (live.ts). Gives the findings as the lint
 * prints them when any is not a marked exception, else null.
 */
export async function lintVisualState(
  page: VisualPage,
  title: string,
  out: string,
  received: Received,
  linting: typeof lintState = lintState,
  stressing: typeof liveStress = liveStress,
): Promise<string | null> {
  const name = stateName(title);
  mkdirSync(out, { recursive: true });
  const file = path.join(out, `${name}.html`);
  writeFileSync(file, await frozenPage(page, received));
  const size = page.viewportSize() ?? { width: 402, height: 874 };
  const dark = await page.evaluate<boolean>("matchMedia('(prefers-color-scheme: dark)').matches");
  // a desktop's screen is held only to DESKTOP_RULES so far, and to none of the harder conditions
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
    ...(dark ? {} : { scheme: 'light' as const }),
  });
  // naming the screen's components is for the review page's sake (a mock's parts, named on it), so a
  // built screen with no review page is not held to it
  const findings = result.findings.filter((f) => (wide ? DESKTOP_RULES.has(f.rule) : f.rule !== 'components'));
  return failed(findings) ? printed(findings, result.checked) : null;
}
