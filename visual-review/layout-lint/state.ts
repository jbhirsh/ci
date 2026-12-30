// Lints one state: captures build and mock, writes pictures and `<state>-lint.json` (ci#250). The
// only maker of result files, for `lint` and `run`.

import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { mustShowSomething } from './blank.ts';
import { PIXELS } from '../../lib/pixels.ts';
import { capture, cropScreen, NARROW, SCALE, STRESS } from './capture.ts';
import type { Condition, Scheme } from './capture.ts';
import type { Step } from './types.ts';
import { checkCount } from './rules.ts';
import { findingsFor } from './result.ts';
import type { LintResult } from './result.ts';
import type { Screen, Stress } from './types.ts';
import { must } from '../../lib/must.ts';

export type StateInput = {
  name: string;
  out: string;
  url: string;
  steps?: Step[];
  width?: number;
  height?: number;
  /** light, to lint the light theme too, as its own state named for it; dark by default */
  scheme?: Scheme;
  /** false leaves out the axe scan, for a screen the caller has already scanned; on by default */
  axe?: boolean;
  mock?: string;
  mockSteps?: Step[];
  /** the app as main has it, with the build's steps: the mock is held to it outside the feature */
  main?: string;
  /** the steps to the same state in main, when the feature's controls aren't there to click (default: build's) */
  mainSteps?: Step[];
  /**
   * css selectors of the same regions on main's page, such as the redrawn bar. What main shows there isn't an edit
   */
  mainFeature?: string[];
  mockWidth?: number;
  mockHeight?: number;
  scale?: number[];
  /** the component to lint (a css selector): picture and measures are cut to it */
  scope?: string;
  /** the mock's own component, when its selector differs from the build's */
  mockScope?: string;
  /**
   * css selectors of the feature's regions (a box per match), shown as "Where the feature is";
   * `data-lint-feature="name"` also marks them
   */
  feature?: string[];
  /** count items missing from or extra in the build as drift (what `run` does) */
  drift?: boolean;
  /** the build already measured under each harder condition (a visual test's own page, live.ts): used instead of capturing them again */
  stress?: Stress[];
};

/** A mock under this share of the build's area is a part of it, and needs a scope. */
const MOCK_SMALLER = 0.6;

/** A page's address: a local file's path becomes a file address, anything with a scheme stays. */
export const addressOf = (u: string) => (/^[a-z][a-z0-9+.-]*:/i.test(u) ? u : pathToFileURL(path.resolve(u)).href);

/**
 * A screen cut to its top-left `w` by `h`. The phone view stays whole, with what was on it before the cut: the
 * spacing rules judge the first screen.
 */
export const fitTo = (sc: Screen, w: number, h: number): Screen => ({
  ...cropScreen(sc, { x: 0, y: 0, w, h, sx: 0, sy: 0 }, h),
  ...(sc.view ? { view: { ...sc.view, whole: sc.view.whole ?? { items: sc.items, features: sc.features } } } : {}),
  width: w,
  height: h,
});

/** A picture cut to its top-left `w` by `h` CSS pixels. */
export function fitPng(png: Buffer, w: number, h: number): Buffer {
  const img = PIXELS.read(png);
  const W = Math.round(w * SCALE);
  const H = Math.round(h * SCALE);
  const data = new Uint8Array(W * H * 4);
  for (let y = 0; y < H; y++) data.set(img.data.subarray(y * img.width * 4, (y * img.width + W) * 4), y * W * 4);
  return PIXELS.write({ width: W, height: H, data });
}

/** An empty page (a dev server's error overlay, a wrong url) would otherwise pass with no checks. */
function nothingMeasured(screen: Screen, what: string) {
  if (screen.items.length === 0)
    throw new Error(`nothing was measured in ${what}: is the page up, and is --scope right?`);
}

/**
 * The state under each harder condition (WCAG 1.4.4, 1.4.10, 1.4.12), build and mock, so slips are
 * found before building.
 */
async function stressOf(i: StateInput, grab: typeof capture): Promise<Stress[]> {
  const conditions = Object.keys(STRESS) as Condition[];
  return Promise.all(
    conditions.map(async (condition) => {
      const width = condition === 'a 320px screen' ? NARROW : i.width;
      const at = (url: string, steps: Step[] | undefined, scope: string | undefined, feature?: string[]) =>
        grab(addressOf(url), steps ?? [], {
          width,
          height: i.height,
          scope,
          band: false,
          feature,
          keep: false,
          condition,
        });
      const [build, mock] = await Promise.all([
        at(i.url, i.steps, i.scope, i.feature),
        i.mock ? at(i.mock, i.mockSteps, i.mockScope ?? i.scope, i.feature) : undefined,
      ]);
      return { condition, build: build.screen, ...(mock ? { mock: mock.screen } : {}) };
    }),
  );
}

/** A capture that opens every page in `scheme`. */
const inScheme =
  (grab: typeof capture, scheme: Scheme): typeof capture =>
  (url, steps, options) =>
    grab(url, steps, { ...options, scheme });

/** A capture with no axe scan. */
const unscanned =
  (grab: typeof capture): typeof capture =>
  (url, steps, options) =>
    grab(url, steps, { ...options, axe: false });

type Grab = typeof capture;
type Captured = Awaited<ReturnType<Grab>>;

/** Starts the captures: the build, and the mock and main beside it (a browser each; see limit.ts). */
function shoot(i: StateInput, grab: Grab) {
  const building = grab(addressOf(i.url), i.steps ?? [], {
    width: i.width,
    height: i.height,
    scope: i.scope,
    band: false,
    feature: i.feature,
    keep: true,
  });
  const mocking = i.mock
    ? grab(addressOf(i.mock), i.mockSteps ?? [], {
        width: i.mockWidth ?? i.width,
        height: i.mockHeight ?? i.height,
        scope: i.mockScope ?? i.scope,
        band: false,
        feature: i.feature,
      })
    : undefined;
  const mainly = i.mock && i.main ? shootMain(i, grab) : undefined;
  mainly?.catch(() => undefined);
  // the build's own failure is the one reported, so the other's is held until it is awaited
  building.catch(() => undefined);
  mocking?.catch(() => undefined);
  return { building, mocking, mainly };
}

const shootMain = (i: StateInput, grab: Grab) =>
  grab(addressOf(must(i.main)), i.mainSteps ?? i.steps ?? [], {
    width: i.width,
    height: i.height,
    scope: i.scope,
    band: false,
    feature: i.mainFeature,
    keep: true,
  });

type Shots = { build: Captured; mocking: Promise<Captured>; mainly: Promise<Captured> | undefined };

/** Adds the mock, and main beside it, to the build's result, both cut to the same area. */
async function holdToMock(i: StateInput, result: LintResult, { build, mocking, mainly }: Shots) {
  const mock = await mocking;
  nothingMeasured(mock.screen, 'the mock');
  mustShowSomething(mock.shown ?? mock.png, 'mock');
  // a mock of one component, held to a whole page, would come back all missing, extra or different
  const area = (sc: Screen) => sc.width * sc.height;
  if (!i.scope && area(mock.screen) < MOCK_SMALLER * area(build.screen))
    throw new Error(
      `${i.name}: the mock is smaller than the build (${mock.screen.width}x${mock.screen.height} against ${build.screen.width}x${build.screen.height}): set a scope (and a mockScope) so the same component of each is compared`,
    );
  // both pictures show the same area: the part of the screen they share, from the top left
  const w = Math.min(build.screen.width, mock.screen.width);
  const h = Math.min(build.screen.height, mock.screen.height);
  if (build.screen.width !== w || build.screen.height !== h) {
    result.build = fitTo(build.screen, w, h);
    writeFileSync(path.join(i.out, result.buildFile), fitPng(build.shown ?? build.png, w, h));
  }
  if (mock.screen.width !== w || mock.screen.height !== h) {
    mock.screen = fitTo(mock.screen, w, h);
    mock.shown = fitPng(mock.shown ?? mock.png, w, h);
  }
  result.mock = mock.screen;
  if (mainly) {
    const main = await mainly;
    nothingMeasured(main.screen, 'main');
    result.main = fitTo(main.screen, w, h);
  }
  result.mockFile = `${i.name}-lint-mock.png`;
  writeFileSync(path.join(i.out, result.mockFile), mock.shown ?? mock.png);
  result.checked += checkCount(mock.screen) + mock.screen.items.length * 4;
}

/**
 * Captures and measures a state, and writes its result and pictures to `out`.
 *
 * @param i what to capture
 * @param capturing the capture, replaced in tests
 */
export async function lintState(i: StateInput, capturing: typeof capture = capture): Promise<LintResult> {
  const scanning = i.axe === false ? unscanned(capturing) : capturing;
  const grab = i.scheme ? inScheme(scanning, i.scheme) : scanning;
  if (!/^[\w-]+$/.test(i.name)) throw new Error(`a state name is letters, digits, - and _`);
  mkdirSync(i.out, { recursive: true });
  const { building, mocking, mainly } = shoot(i, grab);
  const build = await building;
  nothingMeasured(build.screen, 'the build');
  mustShowSomething(build.shown ?? build.png, 'build');
  const result: LintResult = {
    name: i.name,
    findings: [],
    checked: checkCount(build.screen),
    scale: i.scale,
    build: build.screen,
    // the pictures are the lint's own (4x), never the pair's 402px dark screenshots mock-check reads
    buildFile: `${i.name}-lint-build.png`,
  };
  if (i.drift) result.drift = true;
  writeFileSync(path.join(i.out, result.buildFile), build.shown ?? build.png);
  if (mocking) await holdToMock(i, result, { build, mocking, mainly });
  result.stress = i.stress ?? (await stressOf(i, grab));
  result.findings = findingsFor(result);
  writeFileSync(path.join(i.out, `${i.name}-lint.json`), JSON.stringify(result, null, 1));
  return result;
}
