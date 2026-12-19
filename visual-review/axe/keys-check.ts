// The keyboard and focus walk in real WebKit (ci#317, step 5). jbhirsh/ci's sync puts this file into each
// web app's test folder beside axe-check.ts (sync/manifest.json), which runs it after the axe scan on every
// page a visual test ends on: edit it here, never there. It presses Tab through the page, as a person
// without a pointer does, and checks what WCAG asks of that:
//
//   - every control a person can tab to is reached, and focus leaves no part of the page out (2.1.1,
//     2.1.2); while a modal is open, only what is inside it has to be reached;
//   - each focused control shows where focus is: an outline or a ring (2.4.7), at 3 to 1 against what
//     is behind it (1.4.11);
//   - Escape closes an open modal, sheet or menu, and focus lands on a control, not on the page (2.1.2).
//
// A control that is one stop of a group the arrow keys move through (a radio, a tab, a menu item, an
// option) is not asked to be reached by Tab itself: the group is. Only the top frame is walked.
// The page logic is text, as axe-check.ts's is: a function sent into a page would be run through
// coverage and mutation instrumentation the page does not have.

import type { Page } from '@playwright/test';

/** One thing the walk found wrong, in words a person can act on. */
export type KeyProblem = { criterion: string; what: string; where: string };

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

/** Resolves after the next frame and the timers already waiting: a yield to the page's own turn, never a chosen delay. */
const SETTLED = `new Promise((done) => requestAnimationFrame(() => setTimeout(done, 0)))`;

/** True once the modal the walk pressed Escape on is gone from the page, or has no size left. */
const GONE = `(() => {
  const m = window.__keysModal;
  if (!m.isConnected) return true;
  const r = m.getBoundingClientRect();
  return r.width === 0 || r.height === 0;
})()`;

/** The controls a Tab can land on, inside `root` (the whole page when there is no modal). */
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

/**
 * What a control looks like, and what the few elements around it look like (a field's label or box
 * draws the focus sign for it often enough), for the walk to compare with how they look once focus
 * has moved on. Colours are read through a canvas, so any CSS colour (oklch, color-mix) comes back as sRGB.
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
  const [hi, lo] = [luminance(over(a, b)), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}
const differs = (a: Rgba, b: Rgba) => a.some((v, i) => Math.abs(v - b[i]) > 1);

/**
 * How a control shows focus, from how it and the elements around it look focused and unfocused: the
 * colour of the sign and what it is measured against (the strongest, when there are several), or
 * 'text' for an underline that appeared or the browser's own ring (which counts, unmeasured), or null when nothing shows. A sign is an outline, a shadow
 * that was not there, a border or fill that changed.
 */
export function indicator(on: Look, off: Look): { sign: Rgba; against: Rgba } | 'text' | null {
  const found: { sign: Rgba; against: Rgba }[] = [];
  // the browser's own ring is a sign, however the page's other styles change on focus
  if (on.layers.some((l) => l.outline === 'auto')) return 'text';
  let underlined = false;
  on.layers.forEach((l, i) => {
    const o = off.layers[i];
    if (l.outline && l.outline !== 'auto') found.push({ sign: l.outline, against: l.behind });
    for (const sh of l.shadows)
      if (sh.color[3] > 0 && !o.shadows.some((x) => x.text === sh.text))
        found.push({ sign: sh.color, against: l.behind });
    if (l.border[3] > 0 && differs(l.border, o.border)) {
      found.push({ sign: l.border, against: l.behind });
    }
    if (differs(l.background, o.background))
      found.push({ sign: over(l.background, l.behind), against: over(o.background, l.behind) });
    if (l.underline && !o.underline) underlined = true;
  });
  found.sort((x, y) => contrast(y.sign, y.against) - contrast(x.sign, x.against));
  return found[0] ?? (underlined ? 'text' : null);
}

/** The least contrast a focus sign may have against what is behind it (WCAG 1.4.11). */
export const RING_MIN = 3;

/** Whether a sign of focus is too faint against what is behind it. */
export const tooFaint = (ratio: number): boolean => ratio < RING_MIN;

/** Tab through the page and the modal over it, and report what a person using only a keyboard would hit. */
export async function keyboardProblems(page: Page): Promise<KeyProblem[]> {
  const problems: KeyProblem[] = [];
  const modalOpen = await page.evaluate<boolean>(`${MODAL} !== null`);
  const rootExpr = modalOpen ? MODAL : 'document.body';
  // a focus ring that fades in is read mid-fade otherwise
  await page.evaluate(`(() => {
    const s = document.createElement('style');
    s.id = '__keys-calm';
    s.textContent = '*, *::before, *::after { transition: none !important; animation: none !important; }';
    document.head.append(s);
  })()`);
  // start from the top of the page, with focus on nothing: the browser tabs on from where focus last was,
  // so park its starting point in front of everything
  await page.evaluate(`(() => {
    document.activeElement?.blur();
    window.scrollTo(0, 0);
    const mark = document.createElement('span');
    mark.tabIndex = -1;
    (${rootExpr}).prepend(mark);
    mark.focus({ preventScroll: true });
    mark.remove();
  })()`);
  // the elements a person can tab to, kept in the page so each stop is told apart by identity, not by name
  const expectedCount = await page.evaluate<number>(
    `(() => { window.__keysSeen = new Set(); window.__keysFirst = null; window.__keysPrev = null; window.__keysExpected = ${TABBABLE}(${rootExpr}); return window.__keysExpected.length; })()`,
  );
  // one round trip a stop: where focus is, how it looks, and how the control before it looks now
  const STEP = `(() => {
    const look = ${LOOK};
    const e = document.activeElement;
    const prev = window.__keysPrev;
    const off = prev && prev !== e ? look(prev) : null;
    if (!e || e === document.body) return { stop: 'none', off };
    if (e === prev) return { stop: 'stuck', off };
    const again = e === window.__keysFirst;
    window.__keysFirst ??= e;
    window.__keysSeen.add(e);
    window.__keysPrev = e;
    return { stop: again ? 'again' : 'new', off, on: again ? null : look(e) };
  })()`;
  type Step = { stop: 'none' | 'stuck' | 'again' | 'new'; off: Look | null; on?: Look | null };
  let pending: Look | null = null;
  let stuck = 0;
  // judge a control once focus has left it: its look then is the one without a sign of focus
  const judge = (on: Look, off: Look) => {
    const sign = indicator(on, off);
    if (!sign) problems.push({ criterion: '2.4.7', what: 'shows no sign of focus', where: on.who });
    else if (sign !== 'text' && !on.image && tooFaint(contrast(sign.sign, sign.against)))
      problems.push({
        criterion: '1.4.11',
        what: `its sign of focus is ${contrast(sign.sign, sign.against).toFixed(1)} to 1 against what is behind it (needs ${RING_MIN} to 1)`,
        where: on.who,
      });
  };
  // a page has as many stops as controls and some more the browser adds; the cap only ends a trap
  const stops = expectedCount * 2 + 20;
  for (let i = 0; i < stops; i++) {
    await page.keyboard.press('Tab');
    // a page that takes focus back after a frame or a timer (a trap, a widget that restores focus) has done so before the stop is read
    await page.evaluate(SETTLED);
    const step = await page.evaluate<Step>(STEP);
    if (pending && step.off) {
      judge(pending, step.off);
      pending = null;
    }
    // a date or time field has a stop for each of its parts: only a few in a row are a field, more are a trap
    if (step.stop === 'stuck' && ++stuck <= 5) continue;
    if (step.stop !== 'new') break;
    stuck = 0;
    pending = step.on ?? null;
  }
  if (pending) {
    // focus never moved on from the last control: blur it to see how it looks without focus
    await page.evaluate(`document.activeElement?.blur()`);
    judge(pending, await page.evaluate<Look>(`(${LOOK})(window.__keysPrev)`));
  }
  const unreached = await page.evaluate<string[]>(
    `(() => { ${DESCRIBE} return window.__keysExpected.filter((e) => !window.__keysSeen.has(e)).map(describe); })()`,
  );
  for (const who of unreached) {
    problems.push({ criterion: '2.1.1', what: 'is never reached by Tab', where: who });
  }
  await page.evaluate(`document.getElementById('__keys-calm')?.remove()`);
  if (modalOpen) {
    // a modal hears Escape while focus is in it, as a person who tabbed in has it
    await page.evaluate(
      `(() => { const m = ${MODAL}; if (m && !m.contains(document.activeElement)) ${TABBABLE}(m)[0]?.focus(); })()`,
    );
    // Escape closes the topmost modal: it is that one, not whatever lies under it, that must go
    await page.evaluate(`window.__keysModal = ${MODAL}`);
    await page.keyboard.press('Escape');
    // a sheet may slide away first: wait for it to be gone, up to a second
    let closed = true;
    try {
      await page.waitForFunction(GONE, undefined, { timeout: 1000 });
    } catch {
      closed = false;
    }
    const alertQuery = `document.querySelector('[role=alertdialog]') !== null`;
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
        what: 'does not close when Escape is pressed',
        where: await page.evaluate<string>(describeModal),
      });
    }
  }
  return problems;
}

/** A walk's problems as the text a failing test shows. */
export function describeProblems(found: readonly KeyProblem[]): string {
  return found.map((p) => `WCAG ${p.criterion}: ${p.where} ${p.what}`).join('\n');
}
