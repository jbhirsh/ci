// The layout lint rules. `lint` runs them on one screen; the rules are in the `rules-*.ts` files.

import type { Finding, Item, Screen, Stress } from './types.ts';
import { copyFindings } from './copy.ts';
import { numberFindings } from './numbers.ts';
import { motionLengths } from './motion.ts';
import { matchesMock, onlyFeature, pairOf, touchesFeature, underReview } from './rules-mock.ts';
import { buried, contrast, hiddenPart, nativeTick, overlapping, textClipped } from './rules-paint.ts';
import { besideWords, centred, headingSize, hugsSide, labelRoom, padded } from './rules-space.ts';
import { aligned, buttonsBeside, placedAlike, sameEdges, sameSize, tapArea, textSizes } from './rules-align.ts';
import {
  axeFindings,
  barFindings,
  betweenNeighbours,
  bigControl,
  componentNames,
  deadBand,
  iconSize,
  labelField,
  longNames,
  onScreen,
  stressFindings,
  thumbZone,
} from './rules-fit.ts';
import { overlapShare } from './rules-shared.ts';

export * from './rules-shared.ts';
export * from './rules-space.ts';
export * from './rules-align.ts';
export * from './rules-fit.ts';
export * from './rules-paint.ts';
export * from './rules-mock.ts';
export * from './rules-checks.ts';

/**
 * Every one-screen rule, on build or mock. The owner wants mock slips (centering, sizes, edges)
 * fixed before building.
 */
export function lint(all: Screen, scale?: readonly number[], side: 'mock' | 'build' = 'build'): Finding[] {
  // what's mostly hidden is only reported: measuring it would judge what's on top. A screen marking its feature
  // is judged only there; the rest is main's
  const reviewed = underReview(all);
  const screen = {
    ...all,
    items: onlyFeature(reviewed).items.filter((i) => (i.buried ?? 0) < 3),
  };
  // the two spacing rules judge the whole first screen, also where the screen was cut to its mock
  const uncut = { ...all, ...all.view?.whole };
  const spaced = { ...uncut, items: onlyFeature(underReview(uncut)).items.filter((i) => (i.buried ?? 0) < 3) };
  const found = [
    ...buried(all),
    ...centred(screen, all.items),
    ...hugsSide(screen, all.items),
    ...aligned(screen),
    ...besideWords(screen),
    ...sameSize(screen),
    ...buttonsBeside(screen),
    ...placedAlike(screen),
    ...sameEdges(screen),
    ...textSizes(screen, scale),
    ...headingSize(screen),
    ...tapArea(screen),
    ...onScreen(screen),
    ...padded(screen),
    ...labelRoom(screen),
    ...betweenNeighbours(screen),
    ...iconSize(screen),
    ...bigControl(screen),
    ...labelField(screen),
    ...textClipped(screen),
    ...hiddenPart(screen),
    ...contrast(screen),
    ...nativeTick(screen),
    ...overlapping(screen),
    ...longNames(screen),
    ...componentNames(all),
    ...axeFindings(all, side),
    ...numberFindings(screen),
    ...copyFindings(screen),
    ...motionLengths(all),
    ...barFindings(all, side),
    ...deadBand(spaced, uncut.items),
    ...thumbZone(spaced),
  ];
  return side === 'mock' ? found.map((f) => ({ ...f, side })) : found;
}

/**
 * Every finding for a measured build and mock, derived from screens. Severity comes only from
 * `data-lint-ok` marks, so result files can't talk findings away.
 */
/** A matches-mock sentence read backwards: what it calls the build is the mock, and the mock is main. */
const aboutMock = (text: string): string =>
  text
    .replace(/\bthe mock\b/g, '\uE000')
    .replace(/\bthe build\b/g, 'the mock')
    .replace(/\uE000/g, 'main');

/**
 * The mock is the app with only the feature changed (ci#250). Outside its regions it must match
 * main; differences are the mock's to undo.
 *
 * @param mock feature regions say what may differ
 * @param main the app's main, same state
 */
export function mockEdits(mock: Screen, main: Screen, build?: Screen): Finding[] {
  if (!mock.features?.length) return [];
  // the feature: mock and build regions (main pieces they hide aren't removed), and main's `mainFeature` regions
  const drawn = [...mock.features, ...(build?.features ?? []), ...(main.features ?? [])];
  const mockOutside = mock.items.filter((i) => !touchesFeature({ ...mock, features: drawn }, i));
  // this outside piece's twin: not by name alone when the mock has the identical piece inside. So a filter label
  // can't claim the table header
  const outsidePair = (i: Item): Item | undefined => {
    const p = pairOf(mockOutside, i);
    return p && (p.key === i.key || !mock.items.some((m) => m.key === i.key)) ? p : undefined;
  };
  const outside = (s: Screen): Item[] =>
    s.items.filter((i) => {
      if (s === main) {
        // a piece the mock shows outside its feature compares with main's, even when main's row covers it
        if (outsidePair(i)) return true;
        // or it, or its mock pair, lies in the feature (which pushed the row there): the feature's to explain
        return !(touchesFeature({ ...s, features: drawn }, i) || pairOf(mock.items, i));
      }
      return !touchesFeature({ ...s, features: drawn }, i);
    });
  // a mock is a frame of main's page: what main shows below its last piece is cut off, not removed
  const frameEnd = Math.max(0, ...mock.items.map((i) => i.box.y + i.box.h));
  // the feature reflows rows: taller tags push one out of frame. Main's rows past the mock's last piece are cut,
  // not removed
  const shown = outside(main).filter((i) => outsidePair(i));
  const lastShown = Math.max(-1, ...shown.map((i) => i.box.y));
  // only below the feature: a piece above it that the mock lacks was removed, whatever follows it
  const featureTop = Math.min(...drawn.map((r) => r.box.y));
  // a piece new feature pieces cover a tenth or more is hidden, not removed: a header under an open
  // menu
  const newPieces = mock.items.filter((o) => !pairOf(main.items, o) && touchesFeature({ ...mock, features: drawn }, o));
  const coveredByNew = (i: Item) => newPieces.some((o) => overlapShare(i.box, o.box) >= 0.1);
  const there = outside(main).filter(
    (i) =>
      !(coveredByNew(i) && !outsidePair(i)) &&
      i.box.y < frameEnd &&
      (shown.length === 0 || i.box.y <= lastShown + 10 || i.box.y < featureTop),
  );
  // the feature reflows surroundings (taller toolbar), so ignore place and size. Outside it, looks, words and
  // presence must not change. A shared piece moved into frame from beyond main's compared area is main's own
  const outsideMain = outside(main);
  const settled = outside(mock)
    .filter((i) => !(pairOf(outsideMain, i) && !pairOf(there, i)))
    .map((i) => {
      const m = pairOf(there, i);
      return m ? { ...i, box: m.box, ink: m.ink, tap: m.tap } : i;
    });
  return matchesMock(
    { ...main, features: undefined, marked: false, tops: undefined, items: there },
    { ...mock, features: undefined, marked: false, tops: undefined, items: settled },
    true,
  ).map((f) => ({
    ...f,
    rule: 'mock-edit' as const,
    side: 'mock' as const,
    // main was compared as the reference and the mock as the piece under test: said the way the page reads
    title: `${aboutMock(f.title)} (outside the feature, where the mock must be main as it is)`,
    measured: aboutMock(f.measured),
    ...(f.drift === 'missing' ? { at: main.items.find((i) => i.id === f.item)?.box } : {}),
  }));
}

export function findingsOf(
  build: Screen,
  {
    mock,
    scale,
    drift = false,
    main,
    stress,
  }: { mock?: Screen; scale?: readonly number[]; drift?: boolean; main?: Screen; stress?: readonly Stress[] } = {},
): Finding[] {
  return [
    ...(stress ? stressFindings(stress) : []),
    ...lint(build, scale),
    ...(mock
      ? [
          ...lint(mock, scale, 'mock'),
          ...matchesMock(mock, build, drift),
          ...(main ? mockEdits(mock, main, build) : []),
        ]
      : []),
  ];
}
