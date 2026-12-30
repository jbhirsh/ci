// The keyboard and focus walk in real WebKit (ci#317, step 5). jbhirsh/ci's sync copies it into apps beside
// axe-check.ts, which runs it after axe. Edit it in jbhirsh/ci, never in an app.
//
// It presses Tab as a person without a pointer does, and checks WCAG. Only the top frame is walked.
//
// Each tabbable control is reached, and focus shows a 3 to 1 sign (2.4.7, 1.4.11).
// With `fewRepeats`, a long list's later items are passed over.

import type { Page } from '@playwright/test';

/** One thing the walk found wrong, in words a person can act on. */
export type KeyProblem = { criterion: string; what: string; where: string };

/** Page logic is text, as the page lacks instrumentation (axe-check.ts). */
const DESCRIBE = `const describe = (e) => {
  if (!e || e === document.body || e === document.documentElement) return 'the page';
  const t = e.tagName.toLowerCase();
  const id = e.id ? '#' + e.id : '';
  const name = (e.getAttribute('aria-label') || e.textContent || '').trim().replace(/\\s+/g, ' ').slice(0, 30);
  const cls = typeof e.className === 'string' && e.className ? '.' + e.className.trim().split(/\\s+/)[0] : '';
  return t + id + (id ? '' : cls) + (name ? ' "' + name + '"' : '');
};`;

/** The modal currently open, if any: only what is in it can be reached. */
const MODAL = `(() => {
  const open = [...document.querySelectorAll('[role=dialog][aria-modal=true], [role=alertdialog], dialog[open]')]
    .filter((e) => { const r = e.getBoundingClientRect(); return r.width > 0 && r.height > 0; });
  return open.at(-1) ?? null;
})()`;

/** Resolves after the next frame and waiting timers: a yield to the page's turn, never a chosen delay. */
const SETTLED = `new Promise((done) => requestAnimationFrame(() => setTimeout(done, 0)))`;

/** True once the modal the walk pressed Escape on is gone from the page, or has no size left. */
const GONE = `(() => {
  const m = window.__keysModal;
  if (!m.isConnected) return true;
  const r = m.getBoundingClientRect();
  return r.width === 0 || r.height === 0;
})()`;

/**
 * True once focus is in the modal, trying its first control each time. A sheet still drawing may not
 * hear Escape. Also true where none can become tabbable. It reads the modal afresh, in case a
 * loading sheet got swapped.
 */
const FOCUSED = () => `(() => {
  const m = ${MODAL};
  if (!m) return true;
  window.__keysModal = m;
  if (m.contains(document.activeElement)) return true;
  const first = ${TABBABLE}(m)[0];
  if (!first) {
    const coming = 'a[href], button, input:not([type=hidden]):not([type=radio]), select, textarea, summary, [tabindex], [contenteditable=true], [role=button], [role=link], [role=switch], [role=checkbox]';
    return ![...m.querySelectorAll(coming)].some(
      (e) => !e.disabled && !e.closest('[inert], [aria-hidden=true]') && !e.matches('[role=radio], [role=tab], [role=option], [role^=menuitem], [tabindex="-1"]'),
    );
  }
  first.focus();
  return m.contains(document.activeElement);
})()`;

/** Notes where Escape is about to go, and keeps the key's event, for `WHY` if the modal stays. */
const WATCH = `(() => {
  ${DESCRIBE}
  const at = document.activeElement;
  window.__keysAt = { who: describe(at), inside: window.__keysModal.contains(at) };
  window.__keysEscape = null;
  addEventListener('keydown', (e) => { window.__keysEscape = e; }, { capture: true, once: true });
})()`;

/** Why a modal may have stayed open, in words. */
const WHY = `(() => {
  ${DESCRIBE}
  // Escape can load another page, which keeps none of this
  if (!window.__keysAt) return 'the page changed under the walk';
  const { who, inside } = window.__keysAt;
  const key = window.__keysEscape;
  const top = ${MODAL};
  return [
    inside ? 'Escape was pressed on ' + who + ' inside it' : 'focus never got inside it: Escape was pressed on ' + who,
    !key ? 'and the page got no key' : key.defaultPrevented ? 'something called preventDefault' : 'and nothing called preventDefault',
    ...(top && top !== window.__keysModal ? ['then ' + describe(top) + ' opened over it'] : []),
  ].join(', ');
})()`;

/**
 * The controls a Tab can land on, inside `root` (the whole page when there is no modal). Radios,
 * tabs, menu items and options are left out, as arrow keys move through them.
 */
const TABBABLE = `((root) => {
  const sel = 'a[href], button, input:not([type=hidden]), select, textarea, summary, [tabindex], [contenteditable=true], [role=button], [role=link], [role=switch], [role=checkbox]';
  const roving = '[role=radio], [role=tab], [role=menuitem], [role=menuitemradio], [role=menuitemcheckbox], [role=option], input[type=radio]';
  return [...root.querySelectorAll(sel)].filter((e) => {
    if (e.disabled || e.closest('[inert], [aria-hidden=true]')) return false;
    if (e.getAttribute('tabindex') === '-1' || e.matches(roving)) return false;
    // what a closed <details> holds is out of reach, but its summary is not
    const shut = e.closest('details:not([open])');
    if (shut && !(e.tagName === 'SUMMARY' && e.parentElement === shut)) return false;
    const r = e.getBoundingClientRect();
    const s = getComputedStyle(e);
    return r.width > 0 && r.height > 0 && s.visibility !== 'hidden' && s.display !== 'none';
  });
})`;

/** How many items alike make a long list, and how many of them a short walk tabs through. */
const LONG = 8;
const REPEATS = 3;

/**
 * Makes a long list's later items inert, so a short walk passes over them. An item's kind is its tag,
 * class and controls, so one opened or paged is its own kind. Shorter groups, as tabs are, stay whole.
 */
const SKIP_REPEATS = `((root) => {
  const tabbable = ${TABBABLE};
  const control = (e) => [e.tagName, e.type, e.getAttribute('role'), e.getAttribute('class')].join(' ');
  const lists = new Map();
  // an item is one of several siblings of its tag and class that hold controls, a card or a row
  for (const item of root.querySelectorAll('*')) {
    const controls = tabbable(item).map(control);
    if (!controls.length) continue;
    const kind = item.tagName + ' ' + item.getAttribute('class') + '|' + [...new Set(controls)].sort().join('|');
    const kinds = lists.get(item.parentElement) ?? new Map();
    lists.set(item.parentElement, kinds);
    kinds.set(kind, [...(kinds.get(kind) ?? []), item]);
  }
  const later = [...lists.values()].flatMap((kinds) => [...kinds.values()].filter((alike) => alike.length >= ${LONG}).flatMap((alike) => alike.slice(${REPEATS})));
  later.forEach((item) => item.setAttribute('inert', ''));
  window.__keysSkipped = later;
})`;

/**
 * How a control and nearby elements look (labels often draw the focus sign), compared once focus moves. A
 * canvas reads colors, so oklch or color-mix come back sRGB.
 */
const LOOK = `((e) => {
  ${DESCRIBE}
  const ctx = document.createElement('canvas').getContext('2d', { willReadFrequently: true });
  const rgba = (css) => { ctx.clearRect(0, 0, 1, 1); ctx.fillStyle = '#000'; ctx.fillStyle = css; ctx.fillRect(0, 0, 1, 1); const d = ctx.getImageData(0, 0, 1, 1).data; return [d[0], d[1], d[2], d[3] / 255]; };
  const layers = (css) => {
    const out = [];
    let depth = 0, from = 0;
    for (let i = 0; i <= css.length; i++) {
      const c = css[i];
      if (c === '(') depth++;
      else if (c === ')') depth--;
      else if (i === css.length || (c === ',' && depth === 0)) { out.push(css.slice(from, i).trim()); from = i + 1; }
    }
    return out.filter((t) => t && t !== 'none');
  };
  // a date or time field marks the part being typed in itself
  const nativeParts = e.matches('input[type=date], input[type=time], input[type=datetime-local], input[type=month], input[type=week]');
  let image = false;
  // a control drawn over a picture has no one colour behind it, whatever the page's backgrounds say
  // (a picture that takes no pointer events, or one beside the control in the same box, counts too)
  const box = e.getBoundingClientRect();
  let scope = e;
  for (let up = 0; up < 3 && scope.parentElement && scope.parentElement !== document.body; up++) scope = scope.parentElement;
  for (const pic of scope.querySelectorAll('img, video, canvas, picture')) {
    const r = pic.getBoundingClientRect();
    if (r.width > 0 && r.left < box.right && r.right > box.left && r.top < box.bottom && r.bottom > box.top) image = true;
  }
  const layerOf = (n) => {
    const s = getComputedStyle(n);
    let behind = [255, 255, 255, 1];
    const chain = [];
    for (let p = n.parentElement; p; p = p.parentElement) chain.push(p);
    for (const p of chain.reverse()) {
      const cs = getComputedStyle(p);
      if (cs.backgroundImage !== 'none') image = true;
      const c = rgba(cs.backgroundColor);
      if (c[3] > 0) behind = [c[0] * c[3] + behind[0] * (1 - c[3]), c[1] * c[3] + behind[1] * (1 - c[3]), c[2] * c[3] + behind[2] * (1 - c[3]), 1];
    }
    if (s.backgroundImage !== 'none') image = true;
    return {
      outline: s.outlineStyle === 'auto' || (n === e && nativeParts) ? 'auto' : s.outlineStyle !== 'none' && parseFloat(s.outlineWidth) > 0 ? rgba(s.outlineColor) : null,
      shadows: layers(s.boxShadow).map((t) => { const m = /([a-z-]+\\([^)]*\\)|#[0-9a-f]{3,8})/i.exec(t); return { text: t, color: m ? rgba(m[0]) : [0, 0, 0, 0] }; }),
      border: parseFloat(s.borderTopWidth) > 0 ? rgba(s.borderTopColor) : [0, 0, 0, 0],
      background: rgba(s.backgroundColor),
      underline: s.textDecorationLine.includes('underline'),
      behind,
    };
  };
  const list = [];
  for (let n = e, i = 0; n && n !== document.body && i < 4; n = n.parentElement, i++) list.push(layerOf(n));
  // a child that fills most of the control can carry its sign (a card's picture ringed by group-focus-visible)
  const area = box.width * box.height;
  let kids = 0;
  for (const c of e.querySelectorAll('*')) {
    if (kids >= 12) break;
    const r = c.getBoundingClientRect();
    if (r.width * r.height * 2 < area) continue;
    list.push(layerOf(c));
    kids++;
  }
  return { who: describe(e), image, layers: list };
})`;

type Rgba = [number, number, number, number];
/** What the walk reads of one element: what could show focus, and what is behind it. */
export type Layer = {
  /** 'auto' is the browser's own focus ring, whose colour a page can't read */
  outline: Rgba | 'auto' | null;
  shadows: { text: string; color: Rgba }[];
  border: Rgba;
  background: Rgba;
  underline: boolean;
  behind: Rgba;
};
/** What the walk reads of a control: while it has focus, and again once focus has moved on. */
export type Look = { who: string; image: boolean; layers: Layer[] };

const over = (top: Rgba, under: Rgba): Rgba => [
  top[0] * top[3] + under[0] * (1 - top[3]),
  top[1] * top[3] + under[1] * (1 - top[3]),
  top[2] * top[3] + under[2] * (1 - top[3]),
  1,
];
const luminance = ([r, g, b]: Rgba): number => {
  const f = (v: number) => {
    const c = v / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
};
/** WCAG's contrast ratio of two colours (the first drawn over the second when it is see-through). */
export function contrast(a: Rgba, b: Rgba): number {
  const top = luminance(over(a, b));
  const under = luminance(b);
  return (Math.max(top, under) + 0.05) / (Math.min(top, under) + 0.05);
}
const differs = (a: Rgba, b: Rgba) => a.some((v, i) => Math.abs(v - Number(b[i])) > 1);

/**
 * The strongest focus sign and the color it is measured against. It is 'text' for the browser's
 * own ring, or when the only sign is an underline. null: none. Signs: outline, new shadow,
 * changed border or fill.
 */
export function indicator(on: Look, off: Look): { sign: Rgba; against: Rgba } | 'text' | null {
  const found: { sign: Rgba; against: Rgba }[] = [];
  // the browser's own ring is a sign, however the page's other styles change on focus
  if (on.layers.some((l) => l.outline === 'auto')) return 'text';
  const seen = { underlined: false };
  on.layers.forEach((l, i) => {
    const o = off.layers[i];
    // both looks are of one element, so they have the same layers
    if (!o) throw new Error(`no layer ${i} without the focus`);
    if (l.outline && l.outline !== 'auto') found.push({ sign: l.outline, against: l.behind });
    for (const sh of l.shadows)
      if (sh.color[3] > 0 && !o.shadows.some((x) => x.text === sh.text))
        found.push({ sign: sh.color, against: l.behind });
    if (l.border[3] > 0 && differs(l.border, o.border)) {
      found.push({ sign: l.border, against: l.behind });
    }
    if (differs(l.background, o.background))
      found.push({ sign: over(l.background, l.behind), against: over(o.background, l.behind) });
    if (l.underline && !o.underline) seen.underlined = true;
  });
  found.sort((x, y) => contrast(y.sign, y.against) - contrast(x.sign, x.against));
  return found[0] ?? (seen.underlined ? 'text' : null);
}

/** The least contrast a focus sign may have against what is behind it (WCAG 1.4.11). */
export const RING_MIN = 3;

/** Whether a sign of focus is too faint against what is behind it. */
export const tooFaint = (ratio: number): boolean => ratio < RING_MIN;

/**
 * The hang limit for focus to get into a modal, and for it to go after Escape. Past the second it is
 * stuck. 1s was too close: a sheet that closes in 0.2s took 0.83s under load.
 */
const CLOSE_HANG = 10_000;

/** One round trip a stop: where focus is, how it looks, and how the control before it looks now. */
const STEP = `(() => {
  const look = ${LOOK};
  const e = document.activeElement;
  const prev = window.__keysPrev;
  // a control gone from the page has no look left to compare
  const gone = !!prev && !prev.isConnected;
  const off = prev && prev !== e && !gone ? look(prev) : null;
  if (!e || e === document.body) return { stop: 'none', off, gone };
  if (e === prev) return { stop: 'stuck', off, gone };
  const again = e === window.__keysFirst;
  window.__keysFirst ??= e;
  window.__keysSeen.add(e);
  window.__keysPrev = e;
  return { stop: again ? 'again' : 'new', off, gone, on: again ? null : look(e) };
})()`;
type Step = { stop: 'none' | 'stuck' | 'again' | 'new'; off: Look | null; gone?: boolean; on?: Look | null };

/** Calms the page, and parks the walk's start before everything with nothing focused. */
async function park(page: Page, rootExpr: string, fewRepeats: boolean) {
  // A fading focus ring would be read mid-fade. Nothing is painted either, which shortens a long
  // walk. Focus is read from computed styles, not pixels.
  await page.evaluate(`(() => {
    const s = document.createElement('style');
    s.id = '__keys-calm';
    s.textContent = 'html { opacity: 0 !important; } *, *::before, *::after { transition: none !important; animation: none !important; }';
    document.head.append(s);
  })()`);
  if (fewRepeats) await page.evaluate(`(${SKIP_REPEATS})(${rootExpr})`);
  // Start at the top with nothing focused. The browser tabs on from the last focus, so park that start
  // before everything.
  await page.evaluate(`(() => {
    document.activeElement?.blur();
    window.scrollTo(0, 0);
    const mark = document.createElement('span');
    mark.tabIndex = -1;
    (${rootExpr}).prepend(mark);
    mark.focus({ preventScroll: true });
    mark.remove();
  })()`);
}

/** Judges a control once focus has left it: its look then is the one without a sign of focus. */
function judge(problems: KeyProblem[], on: Look, off: Look) {
  const sign = indicator(on, off);
  if (!sign) problems.push({ criterion: '2.4.7', what: 'shows no sign of focus', where: on.who });
  else if (sign !== 'text' && !on.image && tooFaint(contrast(sign.sign, sign.against)))
    problems.push({
      criterion: '1.4.11',
      what: `its sign of focus is ${contrast(sign.sign, sign.against).toFixed(1)} to 1 against what is behind it (needs ${RING_MIN} to 1)`,
      where: on.who,
    });
}

/** Presses Tab until focus comes round, sticks or leaves. Answers the last control still to be judged. */
async function walkStops(page: Page, problems: KeyProblem[], expectedCount: number) {
  let pending: Look | null = null;
  let stuck = 0;
  // a page has as many stops as controls and some more the browser adds; the cap only ends a trap
  const stops = expectedCount * 2 + 20;
  for (let i = 0; i < stops; i++) {
    await page.keyboard.press('Tab');
    // a trap or restoring widget retaking focus after a frame or timer has done so before the read
    await page.evaluate(SETTLED);
    const step = await page.evaluate<Step>(STEP);
    if (step.gone) pending = null;
    if (pending && step.off) {
      judge(problems, pending, step.off);
      pending = null;
    }
    // a date or time field has a stop per part. A few in a row are a field; more are a trap
    if (step.stop === 'stuck' && ++stuck <= 5) continue;
    if (step.stop !== 'new') break;
    stuck = 0;
    pending = step.on ?? null;
  }
  return pending;
}

/** Tabs through `rootExpr`, judging each control's sign of focus and naming those never reached. */
async function walk(page: Page, rootExpr: string, problems: KeyProblem[]) {
  // the tabbable elements, kept in the page so stops are told apart by identity, not name
  const expectedCount = await page.evaluate<number>(
    `(() => { window.__keysSeen = new Set(); window.__keysFirst = null; window.__keysPrev = null; window.__keysExpected = ${TABBABLE}(${rootExpr}); return window.__keysExpected.length; })()`,
  );
  const pending = await walkStops(page, problems, expectedCount);
  if (pending) {
    // focus never moved on from the last control: blur it to see how it looks without focus
    await page.evaluate(`document.activeElement?.blur()`);
    // it can leave the page as it loses focus
    if (await page.evaluate<boolean>(`window.__keysPrev.isConnected`))
      judge(problems, pending, await page.evaluate<Look>(`(${LOOK})(window.__keysPrev)`));
  }
  const unreached = await page.evaluate<string[]>(
    `(() => { ${DESCRIBE} return window.__keysExpected.filter((e) => !window.__keysSeen.has(e)).map(describe); })()`,
  );
  for (const who of unreached) {
    problems.push({ criterion: '2.1.1', what: 'is never reached by Tab', where: who });
  }
}

/** Escape must close the topmost modal and leave focus on a control. */
async function escapeModal(page: Page, hang: number, problems: KeyProblem[]) {
  await page.evaluate(WATCH);
  await page.keyboard.press('Escape');
  // an alert dialog may stay open, so it keeps the short wait
  const alertQuery = `document.querySelector('[role=alertdialog]') !== null`;
  const mayStay = await page.evaluate<boolean>(alertQuery);
  // a sheet may slide away first: wait for it to be gone
  let closed = true;
  try {
    await page.waitForFunction(GONE, undefined, { timeout: mayStay ? Math.min(hang, 1000) : hang });
  } catch {
    closed = false;
  }
  const isAlert = await page.evaluate<boolean>(alertQuery);
  if (closed) {
    const onPage = await page.evaluate<boolean>(
      `document.activeElement === null || document.activeElement === document.body`,
    );
    if (onPage)
      problems.push({
        criterion: '2.1.2',
        what: 'closed with Escape, but focus fell to the page instead of a control',
        where: 'the closed modal',
      });
  } else if (!isAlert) {
    const describeModal = `(() => { ${DESCRIBE} return describe(window.__keysModal); })()`;
    problems.push({
      criterion: '2.1.2',
      what: `does not close when Escape is pressed (${await page.evaluate<string>(WHY)})`,
      where: await page.evaluate<string>(describeModal),
    });
  }
}

/**
 * Tab through the page and its modal, and report what a keyboard user would hit. `hang` is for
 * tests. `fewRepeats` walks three items of each long list, for a list another test walks whole.
 */
export async function keyboardProblems(
  page: Page,
  { hang = CLOSE_HANG, fewRepeats = false } = {},
): Promise<KeyProblem[]> {
  const problems: KeyProblem[] = [];
  const modalOpen = await page.evaluate<boolean>(`${MODAL} !== null`);
  const rootExpr = modalOpen ? MODAL : 'document.body';
  await park(page, rootExpr, fewRepeats);
  await walk(page, rootExpr, problems);
  await page.evaluate(`document.getElementById('__keys-calm')?.remove()`);
  if (fewRepeats) await page.evaluate(`window.__keysSkipped.forEach((item) => item.removeAttribute('inert'))`);
  if (!modalOpen) return problems;
  // a modal hears Escape while focus is in it, as a person who tabbed in has it
  if (!(await page.evaluate<boolean>(FOCUSED()))) {
    // focus that never gets in is not itself a failure: the modal may hear the key anyway
    await page.waitForFunction(FOCUSED(), undefined, { timeout: hang }).catch(() => {});
  }
  // read after the wait, as a modal can close or be swapped while the walk goes on. Escape closes the
  // topmost one: it is that one, not whatever lies under it, that must go
  if (await page.evaluate<boolean>(`(window.__keysModal = ${MODAL}) !== null`)) {
    await escapeModal(page, hang, problems);
  }
  return problems;
}

/** A walk's problems as the text a failing test shows. */
export function describeProblems(found: readonly KeyProblem[]): string {
  return found.map((p) => `WCAG ${p.criterion}: ${p.where} ${p.what}`).join('\n');
}
