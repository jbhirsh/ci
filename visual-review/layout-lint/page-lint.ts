// The generator's last step (ci#250): the review page it wrote is itself measured with the layout
// lint at the phone's 402px and a desktop's 1470px, because a review page that is crooked is no way
// to show someone a crooked screen. Whatever fails is printed with the page, and the gate records
// the page's fingerprint and whether it was clean, so the Artifact hook can hold a page that was
// edited afterwards, or never linted, back from a publish.

import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { capture, type Step } from './capture.ts';
import { printed } from './report.ts';
import { checkCount, lint } from './rules.ts';

export const PAGE_WIDTHS = [402, 1470] as const;

/** `--views phone` or `desktop` limits the page's own lint to that view; anything else (or none) is both. */
export function viewsOf(flag: string | undefined): readonly number[] {
  if (flag === 'phone') return [PAGE_WIDTHS[0]];
  if (flag === 'desktop') return [PAGE_WIDTHS[1]];
  return PAGE_WIDTHS;
}
/** The tallest slice of the page, in CSS px: WebKit refuses a screenshot over 32767 device pixels, which is 8191 CSS px at the 4x the ink is measured at (8000 leaves a margin). */
const PAGE_HEIGHT = 8000;
/** How far one slice of a tall page reaches into the next, more than any item is tall. */
const SLICE_OVERLAP = 400;

/**
 * The states of the page that are lint-measured: as it loads, and with a picture opened larger
 * (a layer over the page, with its own buttons), which nobody sees until they tap one.
 */
/** Every section starts closed, so what is inside one is measured with them all opened, as a person would. */
const OPEN_ALL: Step = {
  run: "document.querySelectorAll('.card.shut .hd').forEach((h) => h.click())",
};

const PAGE_STATES: readonly (readonly [string, readonly Step[]])[] = [
  ['', []],
  [' with every section open', [OPEN_ALL]],
  [
    ' with a picture opened',
    [
      OPEN_ALL,
      // the first row and picture a person can see: a state's tab that is not showing holds some that are hidden
      {
        run: "(() => { const v = (s) => [...document.querySelectorAll(s)].find((e) => e.getClientRects().length > 0); const r = v('.card .lr'); if (r) r.click(); const f = v('.card .pair figure'); if (f) f.click(); })()",
      },
    ],
  ],
];

/**
 * The states a given page offers: the two every page has, the question "update everywhere?" (a
 * background difference is the one that repeats, so a page without one never shows it), and each
 * other tab of a page that holds more than one state.
 */
export function pageStates(html: string): (readonly [string, readonly Step[]])[] {
  // a picture opens from a card, and a card is there only while a finding is open: a page with
  // none has nothing to open (the click would wait its 30 seconds and fail the page's own lint)
  const out = html.includes('"parts":[') ? [...PAGE_STATES] : PAGE_STATES.slice(0, 1);
  if (out.length > 1 && html.includes('Background'))
    out.push([
      ' with the same-difference question',
      [
        OPEN_ALL,
        {
          // only a row that offers the question has the button shown: with none, the page is measured as it is
          run: `(() => { const b = [...document.querySelectorAll('.card .lr')].filter((r) => /Background/.test(r.textContent)).flatMap((r) => [...r.querySelectorAll('.ib.fix')]).find((e) => e.getClientRects().length > 0); if (b) b.click(); })()`,
        },
      ],
    ]);
  const tabs = (html.match(/"units":/g) ?? []).length;
  for (let i = 1; i < tabs; i++)
    out.push([` on its tab ${i + 1}`, [{ run: `window.__reviewShow(${i})` }, OPEN_ALL]]);
  return out;
}

/** A page file's fingerprint: its bytes. */
export const pageStampOf = (file: string): string =>
  createHash('sha256').update(readFileSync(file)).digest('hex').slice(0, 16);

export type PageLint = { clean: boolean; text: string };

/**
 * Measures a page file at each width and reports every finding that is not a marked exception.
 *
 * @param file the page's html
 * @param grab the capture, replaced in tests
 * @param widths the views to measure: both by default, or one when only that view changed
 */
export async function lintPage(
  file: string,
  grab: typeof capture = capture,
  widths: readonly number[] = PAGE_WIDTHS,
): Promise<PageLint> {
  const states = pageStates(readFileSync(file, 'utf8'));
  // each width and state is measured at once, each in a browser of its own (limit.ts holds them
  // to the cores); its slices stay one after another, as each one's height says whether there is
  // another. What they say is joined in the order the page lists them.
  const jobs = widths.flatMap((width) =>
    states.map(([label, steps]) => measureState(file, width, label, steps, grab)),
  );
  for (const j of jobs) j.catch(() => undefined);
  const out: string[] = [];
  let clean = true;
  for (const job of jobs) {
    const done = await job;
    out.push(...done.lines);
    if (!done.clean) clean = false;
  }
  return { clean, text: out.join('\n') };
}

/** One state at one width, measured in as many slices as its height needs. */
async function measureState(
  file: string,
  width: number,
  label: string,
  steps: readonly Step[],
  grab: typeof capture,
): Promise<{ lines: string[]; clean: boolean }> {
  const lines: string[] = [];
  let clean = true;
  // a page taller than one picture is measured in overlapping slices (an item the edge of one
  // cuts is measured whole in the next), so none of it goes unlooked-at
  let judgedTo = 0;
  for (
    let from = 0, height = 1;
    from === 0 || from + SLICE_OVERLAP < height;
    from += PAGE_HEIGHT - SLICE_OVERLAP
  ) {
    const { screen, pageHeight, scrollY } = await grab(
      `${pathToFileURL(file).href}#lint`,
      from ? [...steps, { slice: from }] : steps,
      width,
      PAGE_HEIGHT,
      undefined,
      undefined,
      true,
    );
    height = pageHeight ?? 0;
    if (screen.items.length === 0)
      throw new Error(`nothing was measured in the page at ${width}px${label}`);
    // the page is scrolled as far as it goes (the last slice is clamped): the slice says where it really starts
    const top = scrollY ?? from;
    // what lay wholly inside the slice before was judged there; only what the edge cut, and what is new, is judged here
    const found = lint(screen).filter((f) => {
      const it = screen.items.find((i) => i.id === f.item);
      // a box the slice's edge cuts has only part of its contents in the slice: its padding can't be judged here
      if (
        f.rule === 'padded' &&
        it &&
        (it.box.y < -0.5 || it.box.y + it.box.h > screen.height + 0.5)
      )
        return false;
      return !it || top + it.box.y + it.box.h > judgedTo || judgedTo === 0;
    });
    judgedTo = top + screen.height;
    if (found.some((f) => f.severity === 'fix')) clean = false;
    const at = height > PAGE_HEIGHT ? ` (from ${Math.round(top)}px down)` : '';
    lines.push(`page at ${width}px${label}${at}: ${printed(found, checkCount(screen))}`);
  }
  return { lines, clean };
}
