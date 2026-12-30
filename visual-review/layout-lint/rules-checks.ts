// How many checks of each kind ran, as the review page lists them.

import type { Box, Item, Screen } from './types.ts';
import { within } from './rules-shared.ts';
import { groups } from './rules-align.ts';
import { must } from '../../lib/must.ts';

/** One kind of check and how many of it ran, in words a person can read. */
export type Check = {
  label: string;
  /** the checks in plain steps, for the hover */
  steps: string[];
  /** one sentence, for the lint's own output */
  what: string;
  n: number;
  /** how many of the n passed, once the failures are taken off (the review page fills it in) */
  pass?: number;
  /** what failed under it, by name */
  failed?: string[];
  /** the same failures as words for the hover: each piece named, the missing and the extra counted */
  failedText?: string;
  /** each rule of the check, in order, with the pieces that failed it (the review page fills it in) */
  rules?: { text: string; failedText?: string }[];
};

/** The check a rule belongs to, as the review page lists them. */
export const CHECK_OF: Record<string, string> = {
  centred: 'Centring',
  'native-tick': 'Centring',
  aligned: 'Alignment',
  'same-edges': 'Alignment',
  'between-neighbours': 'Alignment',
  'label-field': 'Alignment',
  'same-size': 'Same size',
  'same-gaps': 'Same size',
  alike: 'Same size',
  'placed-alike': 'Alignment',
  'icon-size': 'Same size',
  'text-sizes': 'Text sizes',
  'tap-area': 'Tap areas',
  'big-control': 'Tap areas',
  'on-screen': 'On screen',
  padded: 'Padding',
  'text-clipped': 'Readable',
  'hidden-part': 'Readable',
  buried: 'On screen',
  contrast: 'Readable',
  overlapping: 'Readable',
  'long-name': 'Readable',
  components: 'Readable',
  'matches-mock': 'Matches the mock',
  'mock-edit': 'Matches the mock',
  axe: 'Accessibility',
  safearea: 'Accessibility',
  'dead-band': 'Spacing',
  'thumb-zone': 'Spacing',
  stress: 'Text size and zoom',
  copy: 'Copy',
  'edge-contrast': 'Readable',
  'line-length': 'Readable',
  'early-wrap': 'Readable',
  'body-size': 'Text sizes',
  'field-size': 'Text sizes',
  'drop-width': 'Spacing',
  'pill-words': 'Centring',
  'gap-scale': 'Spacing',
  gutter: 'Spacing',
  motion: 'Motion length',
  'row-align': 'Alignment',
  'wrapped-button': 'Alignment',
  'wrapped-text': 'Alignment',
  'icon-text': 'Alignment',
  'text-column': 'Readable',
};

export const STEPS: Record<string, string[]> = {
  Centring: [
    'Measure the drawn pixels of the icon, label or number',
    'Find the middle of its button or row',
    'Pass when they are within half a pixel, or a button’s two sides within 16px',
  ],
  'Same size': [
    'Find things made to look alike, such as chips or list rows',
    'Compare their widths and heights',
    'Compare the gaps between them',
  ],
  Alignment: ['Find columns and rows of things', 'A column shares one left edge', 'A row shares one middle line'],
  'Text sizes': [
    'Collect every text size on the screen',
    'They must come from one scale, with paragraphs at 14px or more, and a phone’s fields at 16px',
    'No one-off sizes',
  ],
  'Tap areas': [
    'Find every button, link and switch',
    'Measure the area that answers a tap',
    'Pass at 44px or more, however small it is drawn',
  ],
  Padding: [
    'Find cards and rows with a fill or border',
    'Measure the gap from the content to each edge',
    'Pass at 6px or more, or even on both sides',
  ],
  Readable: [
    'Find text that a box cuts short, or a piece partly hidden',
    'Measure the text colour against the colour behind it, and a field or switch edge against its background',
    'Pass at 4.5 to 1 (3 to 1 for large text and edges), lines of 80 characters or fewer, and no two buttons on top of each other',
  ],
  'On screen': ['Find everything drawn', 'Nothing is cut off by the screen edge'],
  'Text size and zoom': [
    'Measure the screen again with text at 200%, at 320px wide, and with WCAG 1.4.12 spacing',
    'Nothing is cut off, hidden or run into another piece',
    'Nothing runs past the screen edge',
  ],
  Accessibility: [
    "Run axe-core's WCAG A and AA rules and its best-practice rules in WebKit",
    'Each element a rule fails on is one finding',
    "A bar pinned to the bottom of a phone screen reserves the home indicator's space",
    "On a mock only the feature's own regions fail",
  ],
  Spacing: [
    'Find the gaps between pieces that sit side by side or one under another',
    'A gap is 4, 8, 12, 16 or 24px, or a multiple of 8 above that',
    'On a phone, nothing sits closer than 16px to the screen edge unless it runs edge to edge',
  ],
  Copy: [
    'Read the words of every button, message and label',
    'A button names its action in a few words, and no spelling is British',
    'An error says what to do next',
  ],
  'Motion length': [
    'Read how long every transition and animation on the screen runs',
    'Each should run between 150 and 250ms',
    'A length outside that is a warning, never a failure',
  ],
  'Matches the mock': [
    'Place: where it sits',
    'Size: width and height',
    'Text: size and weight',
    'Look: colours and corners',
  ],
};

/**
 * What `lint` checked on a screen, kind by kind. With `within`, only the items that sit inside that
 * box (a component of the screen).
 */
export function checksOf(screen: Screen, region?: Box, only?: string): Check[] {
  const items = only
    ? screen.items.filter((i) => i.id === only || i.container === only)
    : region
      ? screen.items.filter((i) => within(i.box, region))
      : screen.items;
  const grouped = (key: (i: Item) => string | undefined) => groups(items, key).reduce((n, g) => n + g.length, 0);
  return [
    {
      label: 'Centring',
      steps: must(STEPS['Centring']),
      what: 'Icons, labels and numbers are measured on their drawn pixels, not their box, and must sit within half a pixel of the middle of their button or row.',
      n: items.filter((i) => i.ink && i.centres && i.container).length,
    },
    {
      label: 'Same size',
      steps: must(STEPS['Same size']),
      what: 'Things made to look alike (a row of chips, the rows of a list) must be the same width and height, with the same gap between each.',
      n: grouped((i) => i.group) * 2,
    },
    {
      label: 'Alignment',
      steps: must(STEPS['Alignment']),
      what: 'A column of things must share one left edge, and a row of things must share one middle line.',
      n: grouped((i) => i.stack) * 2,
    },
    {
      label: 'Text sizes',
      steps: must(STEPS['Text sizes']),
      what: 'Text uses only a few sizes from one scale (title, body, subtext), never a one-off size.',
      n: items.filter((i) => i.font).length,
    },
    {
      label: 'Tap areas',
      steps: must(STEPS['Tap areas']),
      what: 'Every button, link and switch answers a tap on at least 44px, even when it is drawn smaller.',
      n: items.filter((i) => i.kind === 'control').length,
    },
    {
      label: 'Padding',
      steps: must(STEPS['Padding']),
      what: 'A card or row leaves room inside it: its content sits at least 6px from each edge, or evenly spaced.',
      n: items.filter((i) => i.kind === 'box' && i.paint).length,
    },
    {
      label: 'On screen',
      steps: must(STEPS['On screen']),
      what: 'Nothing is cut off by, or runs past, the edge of the screen.',
      n: items.length,
    },
    {
      label: 'Accessibility',
      steps: must(STEPS['Accessibility']),
      what: "axe-core's WCAG A and AA rules and its best-practice rules run on the real page in WebKit; each element a rule fails on is a finding. A touch target a modal covers all over is left out.",
      n: (screen.axe ? 1 : 0) + (screen.bars?.length ?? 0),
    },
    {
      label: 'Copy',
      steps: must(STEPS['Copy']),
      what: 'Buttons say what they do in a few words, spellings are American, and an error says what to do next.',
      n: items.filter((i) => i.kind === 'control' || i.alert).length,
    },
    {
      label: 'Motion length',
      steps: must(STEPS['Motion length']),
      what: 'Transitions and animations run between 150 and 250ms; a different length is a warning, since it reads as a flicker or a wait.',
      n: screen.motion ? 1 : 0,
    },
  ];
}

/** How many individual checks `lint` ran on a screen, so a list can say how many passed. */
export const checkCount = (screen: Screen): number => checksOf(screen).reduce((n, c) => n + c.n, 0);
