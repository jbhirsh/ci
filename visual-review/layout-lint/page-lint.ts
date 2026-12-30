// The generator's last step (ci#250): the review page is linted at 402px and 1470px. A crooked
// review page can't show crooked screens. The gate records its fingerprint and cleanness, so the
// hook holds edited or unlinted pages.

import { hashOf } from './stamps.ts';
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { capture } from './capture.ts';
import type { Step } from './types.ts';
import { printed } from './report.ts';
import { checkCount, lint } from './rules.ts';

export const PAGE_WIDTHS = [402, 1470] as const;

/** `--views phone` or `desktop` limits the page's own lint to that view; anything else (or none) is both. */
export function viewsOf(flag: string | undefined): readonly number[] {
  if (flag === 'phone') return [PAGE_WIDTHS[0]];
  if (flag === 'desktop') return [PAGE_WIDTHS[1]];
  return PAGE_WIDTHS;
}
/**
 * The tallest page slice, in CSS px. WebKit refuses screenshots over 32767 device pixels: 8191 CSS px at the ink's 4x
 * (8000 leaves margin).
 */
const PAGE_HEIGHT = 8000;
/** How far one slice of a tall page reaches into the next, more than any item is tall. */
const SLICE_OVERLAP = 400;

// steps are built when asked for, not as the module loads, so a test of pageStates reads every one

/** Every section starts closed, so what is inside one is measured with them all opened, as a person would. */
const openAll = (): Step => ({
  run: "document.querySelectorAll('.card.shut .hd').forEach((h) => h.click())",
});

/**
 * The page states linted: as loaded, and with a picture enlarged. That layer has its own buttons,
 * unseen until tapped.
 */
function everyPageStates(): (readonly [string, readonly Step[]])[] {
  return [
    ['', []],
    [' with every section open', [openAll()]],
    [
      ' with a picture opened',
      [
        openAll(),
        // the first visible row and picture: a hidden state tab holds hidden ones
        {
          run: "(() => { const v = (s) => [...document.querySelectorAll(s)].find((e) => e.getClientRects().length > 0); const r = v('.card .lr'); if (r) r.click(); const f = v('.card .pair figure'); if (f) f.click(); })()",
        },
      ],
    ],
  ];
}

/**
 * A page's states: the two every page has, "update everywhere?", and each other state tab. Only a
 * repeating background difference shows that question.
 */
export function pageStates(html: string): (readonly [string, readonly Step[]])[] {
  // pictures open from cards, which exist only with open findings. Without any, the click waits 30
  // seconds and fails the lint
  const every = everyPageStates();
  const out = html.includes('"parts":[') ? every : every.slice(0, 1);
  if (out.length > 1 && html.includes('Background'))
    out.push([
      ' with the same-difference question',
      [
        openAll(),
        {
          // only a row that offers the question has the button shown: with none, the page is measured as it is
          run: `(() => { const b = [...document.querySelectorAll('.card .lr')].filter((r) => /Background/.test(r.textContent)).flatMap((r) => [...r.querySelectorAll('.ib.fix')]).find((e) => e.getClientRects().length > 0); if (b) b.click(); })()`,
        },
      ],
    ]);
  const tabs = html.split('"units":').length - 1;
  for (let i = 1; i < tabs; i++) out.push([` on its tab ${i + 1}`, [{ run: `window.__reviewShow(${i})` }, openAll()]]);
  return out;
}

/** A page file's fingerprint: its bytes. */
export const pageStampOf = (file: string): string => hashOf(readFileSync(file));

export type PageLint = { clean: boolean; text: string };

/**
 * Measures a page file at each width and reports unmarked findings.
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
  // widths and states are measured in parallel, each in its own browser (limit.ts caps them), and
  // joined in page order
  const jobs = widths.flatMap((width) => states.map(([label, steps]) => measureState(file, width, label, steps, grab)));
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
  // pages taller than one picture are measured in overlapping slices, so an edge-cut item is whole
  // in the next
  let judgedTo = 0;
  // the picture is dropped as each slice comes back: slices captured ahead would hold them all at once
  const slice = async (from: number) => {
    const { screen, pageHeight, scrollY } = await grab(
      `${pathToFileURL(file).href}#lint`,
      from ? [...steps, { slice: from }] : steps,
      width,
      PAGE_HEIGHT,
      undefined,
      undefined,
      true,
    );
    return { screen, pageHeight, scrollY };
  };
  const STEP = PAGE_HEIGHT - SLICE_OVERLAP;
  // slices implied by the first's height are captured at once (limit.ts caps), judged in order. A
  // taller page's rest is captured as found
  const ahead = new Map<number, ReturnType<typeof slice>>();
  for (let from = 0, height = 1; from === 0 || from + SLICE_OVERLAP < height; from += STEP) {
    const { screen, pageHeight, scrollY } = await (ahead.get(from) ?? slice(from));
    height = pageHeight ?? 0;
    if (screen.items.length === 0) throw new Error(`nothing was measured in the page at ${width}px${label}`);
    if (from === 0)
      for (let next = STEP; next + SLICE_OVERLAP < height; next += STEP) {
        const shot = slice(next);
        // a failure is thrown where the slice is awaited, or not at all if the page turned out shorter
        shot.catch(() => undefined);
        ahead.set(next, shot);
      }
    // the page scrolls as far as it can (last slice clamped): the slice reports where it starts
    const top = scrollY ?? from;
    // what lay wholly inside the slice before was judged there; only what the edge cut, and new items, here
    const found = lint(screen).filter((f) => {
      // a slice is taller than a phone, so no button can be judged in or out of reach
      if (f.rule === 'thumb-zone') return false;
      const it = screen.items.find((i) => i.id === f.item);
      // a box cut by the slice edge holds only part of its contents, so its padding can't be judged
      if (f.rule === 'padded' && it && (it.box.y < -0.5 || it.box.y + it.box.h > screen.height + 0.5)) return false;
      return !it || top + it.box.y + it.box.h > judgedTo || judgedTo === 0;
    });
    judgedTo = top + screen.height;
    if (found.some((f) => f.severity === 'fix')) clean = false;
    const at = height > PAGE_HEIGHT ? ` (from ${Math.round(top)}px down)` : '';
    lines.push(`page at ${width}px${label}${at}: ${printed(found, checkCount(screen))}`);
  }
  return { lines, clean };
}
