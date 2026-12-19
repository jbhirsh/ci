// The layout lint (ci#250), run from the ci clone against a running page:
//
//   node <ci clone>/visual-review/layout-lint/cli.ts lint --url <url> --name <state> --out <dir>
//        [--steps steps.json] [--mock <url> --mock-steps mock-steps.json] [--scale 12,14,16] [--scope <css selector of an open dialog>]
//        [--width 1470 --height 956] (a desktop screen; --mock-width and --mock-height when the mock differs)
//   node <ci clone>/visual-review/layout-lint/cli.ts run states.json [--only <state>[,<state>]] [--views phone|desktop] [--watch]
//        (the three passes over every state: mock, build, and each against the other; run.ts)
//   node <ci clone>/visual-review/layout-lint/cli.ts coverage states.json
//        (the new html, against main's, must be shown by some state: coverage.ts; `run` does it after every state)
//   node <ci clone>/visual-review/layout-lint/cli.ts page <dir> [--title <title>] [--kind mock|build|screens] [--findings] [--views phone|desktop]
//   node <ci clone>/visual-review/layout-lint/cli.ts snapshot --url <main's running app> --out mock.html [--steps steps.json] [--width 402 --height 874]
//        (the mock's starting point: main's own html in that state, frozen; edit only the feature in it, then name main's address as the state's "main")
//   node <ci clone>/visual-review/layout-lint/cli.ts check-page <page.html>
//        (any other page, a plan or a report: lints it at 402px and 1470px and, when clean, lets exactly these bytes be published; gate-hook.ts)
//   node <ci clone>/visual-review/layout-lint/cli.ts round <dir> --comments comments.json --threads <n>
//        (when the owner presses Done: record what each comment says about the rules, open the next round)
//
// `lint` opens the page at 402px (steps first, to reach the state: click, fill, press, wait,
// goto), takes a 4x picture, measures it, runs every rule (and the build-against-mock rule when
// `--mock` names the approved mock's page or file), prints the findings, and writes
// `<state>-lint.json`, `<state>-build.png` and `<state>-mock.png` to `<dir>`. It exits 1 when
// anything is not a marked exception. `page` turns every `*-lint.json` in `<dir>` into
// `index.html`, the review page to publish with the Artifact tool (publish `<dir>/index.html`
// with the pictures as `files`). A deliberate difference is marked in the page's code,
// `data-lint-ok="rule: reason"`, which the page's list shows as "deliberate".
//
// Good to know: a mark covers its own element and its enclosing control, so mark each icon or its
// control, never a plain wrapper. `--scope` leaves the page's header out of the measuring, so the
// author checklist for mock-check lists only what is inside the scope. A finding tagged "(mock)"
// is in the mock and fails the pair too. A page that measures no items fails loudly.

import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { capture, stepsOf } from './capture.ts';
import { namerOf } from './names.ts';
import { snapshot } from './snapshot.ts';
import { addressOf } from './state.ts';
import { pageHtml } from './page.ts';
import type { PageState } from './page.ts';
import { failed, printed, rows } from './report.ts';
import { checksOf, STEPS, touchesFeature } from './rules.ts';
import type { Check } from './rules.ts';
import {
  alikeOf,
  gateOf,
  problems,
  readGate,
  stamp,
  startRound,
  stateRound,
  writeGate,
} from './gate.ts';
import type { Kind, RoundComment } from './gate.ts';
import { checkCrops } from './crops.ts';
import { coverageFailures, runCoverage } from './coverage.ts';
import { PAGE_WIDTHS, lintPage, pageStampOf, viewsOf } from './page-lint.ts';
import { hashOf, recordStamp } from './stamps.ts';
import { readManifest, runStates, statesInView, watchStates } from './run.ts';
import { isMain } from '../../lib/entry.ts';
import { lintState } from './state.ts';
import { findingsFor, readResult } from './result.ts';
import type { LintResult } from './result.ts';
import type { Box, Item, Screen } from './types.ts';

export function args(argv: string[]) {
  const flags = new Map<string, string>();
  const rest: string[] = [];
  for (let i = 0; i < argv.length; i++) {
    // a flag with no value (`--findings`, `--watch`) is one followed by another flag or nothing
    if (argv[i].startsWith('--'))
      flags.set(argv[i].slice(2), argv[i + 1]?.startsWith('--') ? '' : (argv[++i] ?? ''));
    else rest.push(argv[i]);
  }
  return { flags, rest };
}

const need = (flags: Map<string, string>, name: string) => {
  const v = flags.get(name);
  if (!v) throw new Error(`--${name} is needed (see the header of ${import.meta.filename})`);
  return v;
};

/** A --width or --height in px, or undefined for the phone's 402 by 874. */
export function sizeOf(flags: Map<string, string>, name: string): number | undefined {
  const v = flags.get(name);
  if (v === undefined) return undefined;
  const n = Number(v);
  if (!Number.isInteger(n) || n < 100 || n > 4000)
    throw new Error(`--${name} is a size in px between 100 and 4000`);
  return n;
}

export async function runLint(
  flags: Map<string, string>,
  grab: typeof capture = capture,
): Promise<number> {
  const scale = flags.get('scale')?.split(',').map(Number);
  if (scale?.some((n) => !Number.isFinite(n)))
    throw new Error('--scale is sizes in px, like 12,14,16');
  const stepsFlag = (f: string) => (flags.has(f) ? stepsOf(flags.get(f) as string) : undefined);
  const out = need(flags, 'out');
  const result = await lintState(
    {
      name: need(flags, 'name'),
      out,
      url: need(flags, 'url'),
      steps: stepsFlag('steps'),
      width: sizeOf(flags, 'width'),
      height: sizeOf(flags, 'height'),
      mock: flags.get('mock'),
      mockSteps: stepsFlag('mock-steps'),
      mockWidth: sizeOf(flags, 'mock-width'),
      mockHeight: sizeOf(flags, 'mock-height'),
      scale,
      scope: flags.get('scope'),
      mockScope: flags.get('mock-scope'),
    },
    grab,
  );
  stamp(out, [result.name]);
  console.log(printed(result.findings, result.checked));
  return failed(result.findings) ? 1 : 0;
}

/** The page's states from a directory of results, each with its round and any reason it was not checked. */
/** What a result checked, kind by kind: the build's, the mock's, and the mock against the build. */
function checksFor(r: LintResult): Check[] {
  const all = [...checksOf(r.build), ...(r.mock ? checksOf(r.mock) : [])];
  const merged: Check[] = [];
  for (const k of all) {
    const known = merged.find((m) => m.label === k.label);
    if (known) known.n += k.n;
    else merged.push({ ...k });
  }
  return r.mock
    ? [
        ...merged,
        {
          label: 'Matches the mock',
          steps: STEPS['Matches the mock'],
          what: 'Every named piece has the same place, size, text size, colours and weight in the mock and in the build.',
          n: r.mock.items.length * 4,
        },
      ]
    : merged;
}

/** An item that overlaps one of the screen's feature regions at all. */
function underFeature(s: Screen, i: Item): boolean {
  return (s.features ?? []).some(
    (f) =>
      Math.min(i.box.x + i.box.w, f.box.x + f.box.w) > Math.max(i.box.x, f.box.x) &&
      Math.min(i.box.y + i.box.h, f.box.y + f.box.h) > Math.max(i.box.y, f.box.y),
  );
}

/** The boxes of a screen's words, controls, icons and chips, which a picture's crop is never cut through. */
function piecesOf(s: Screen): Box[] {
  const round = (n: number) => Math.round(n * 10) / 10;
  return (
    s.items
      .filter((i) => i.kind !== 'image' && i.box.w > 0 && i.box.h > 0)
      // a box counts when it is a chip or a pill, not a panel or a row that holds them
      .filter((i) => i.kind !== 'box' || (i.box.w <= 420 && i.box.h <= 64))
      // words are cut through however large their cell is; a panel or row that is a tenth of the screen is a place, not a piece
      .filter((i) => i.box.w * i.box.h < (i.kind === 'text' ? 0.35 : 0.1) * s.width * s.height)
      // what lies partly under the feature (a table header behind an open menu) is hidden by it, so no crop is cut round it
      .filter((i) => touchesFeature(s, i) || !underFeature(s, i))
      .map((i) => ({ x: round(i.box.x), y: round(i.box.y), w: round(i.box.w), h: round(i.box.h) }))
  );
}

/**
 * The size a picture really has, in the CSS pixels of its screen: read from the PNG's header (its
 * width over the screen's width is the pixel ratio). A mock whose frame was cropped off the picture is
 * shorter than the screen its items were measured on, and the page seats it at the bottom.
 */
function pictureSize(
  dir: string,
  file: string,
  screenWidth: number,
): { width: number; height: number } | undefined {
  try {
    const head = readFileSync(path.join(dir, file)).subarray(16, 24);
    const w = head.readUInt32BE(0);
    const h = head.readUInt32BE(4);
    return w > 0 && screenWidth > 0
      ? { width: w / (w / screenWidth), height: h / (w / screenWidth) }
      : undefined;
  } catch {
    return undefined;
  }
}

export function statesOf(dir: string): { states: PageState[]; lintOutput: string } {
  const files = readdirSync(dir)
    .filter((f) => f.endsWith('-lint.json'))
    .sort();
  if (files.length === 0) throw new Error(`${dir} has no *-lint.json: run the lint first`);
  const gate = readGate(dir);
  const results = files.map((f) => readResult(path.join(dir, f)));
  const cross = alikeOf(dir);
  const states = results.map((r): PageState => {
    const size = (s: Screen) => ({ width: s.width, height: s.height });
    const shown = (s: Screen, file: string) => {
      const real = pictureSize(dir, file, s.width);
      return real && real.height < s.height - 2 ? { picture: real } : {};
    };
    const byId = new Map(r.build.items.map((i) => [i.id, i.container]));
    return {
      name: r.name,
      mock:
        r.mock && r.mockFile
          ? { file: r.mockFile, ...size(r.mock), ...shown(r.mock, r.mockFile) }
          : undefined,
      build: { file: r.buildFile, ...size(r.build), ...shown(r.build, r.buildFile) },
      rows: rows([...findingsFor(r), ...(cross.get(r.name) ?? [])], r.build, r.mock, r.checked),
      checks: checksFor(r),
      containerOf: (id) => byId.get(id),
      namer: namerOf(r.build, r.mock),
      pieces: { mock: r.mock ? piecesOf(r.mock) : undefined, build: piecesOf(r.build) },
      features: { mock: r.mock?.features, build: r.build.features },
      checksIn: (box, item) => {
        const own = checksOf(r.build, item ? undefined : box, item);
        const there = own.find((c) => c.label === 'On screen')?.n ?? 0;
        return r.mock
          ? [
              ...own,
              {
                label: 'Matches the mock',
                steps: STEPS['Matches the mock'],
                what: 'Every named piece has the same place, size, text size, colours and weight in the mock and in the build.',
                n: there * 4,
              },
            ]
          : own;
      },
      round: gate ? stateRound(gate, r.name) : undefined,
      notChecked: gate?.notChecked[r.name],
    };
  });
  const lintOutput = results
    .map(
      (r) => `${r.name}\n${printed([...findingsFor(r), ...(cross.get(r.name) ?? [])], r.checked)}`,
    )
    .join('\n\n');
  return { states, lintOutput };
}

const KINDS = ['mock', 'build', 'screens'] as const;

/**
 * Writes the page from current results (gate.ts): the review page when every finding is resolved,
 * otherwise a findings page for the owner to mark fix or not fixing.
 *
 * @param dir the results directory
 * @param flags `--kind mock|build|screens` (screens by default), `--title`
 * @returns 1, printing what is stale, when the page may not be written yet
 */
export async function runPage(
  dir: string,
  flags: Map<string, string>,
  grab: typeof capture = capture,
): Promise<number> {
  const kind = (flags.get('kind') ?? 'screens') as Kind;
  if (!KINDS.includes(kind)) throw new Error(`--kind is one of ${KINDS.join(', ')}`);
  const gate = gateOf(dir);
  // the new html must all be in some state (coverage.ts); a findings page is read before that is fixed
  const uncovered = flags.has('findings') ? [] : coverageFailures(dir);
  if (uncovered.length) {
    console.error(
      `no page yet: the feature adds html no state shows (cli.ts coverage, then add states):\n${uncovered.map((p) => `  ${p}`).join('\n')}`,
    );
    return 1;
  }
  // a findings page is for the owner to read what the lint found before any agent is told: it
  // carries no marker, so the publish hook never takes it for a review page
  // the owner marks fix or not fixing on the open findings, so a page is always written for
  // them; only results that can't be trusted (stale, never run) stop it. With findings still open
  // it is a findings page, never one the publish hook takes for the final review page.
  const stuck = flags.has('findings') ? [] : problems(dir, gate, kind, false);
  if (stuck.length) {
    console.error(
      `no page yet: the results are not usable (fix them, run again):\n${stuck.map((p) => `  ${p}`).join('\n')}`,
    );
    return 1;
  }
  const open = problems(dir, gate, kind);
  const findings = flags.has('findings') || open.length > 0;
  if (open.length && !flags.has('findings'))
    console.log(
      `findings are still open, so this is a findings page (not publishable as the final review):\n${open.map((p) => `  ${p}`).join('\n')}`,
    );
  const { states, lintOutput } = statesOf(dir);
  const html = pageHtml({
    title: flags.get('title') ?? 'Mock vs build',
    states,
    lintOutput,
    page: findings ? undefined : gate.page,
    rounds: gate.rounds,
  });
  const file = path.join(dir, 'index.html');
  writeFileSync(file, html);
  // the last step: the page itself is linted at 402px and 1470px
  const views = viewsOf(flags.get('views'));
  const lintedPage = await lintPage(file, grab, views);
  // the page's own crops are measured too: a crop that runs past its picture or cuts a neighbouring control is the generator's fault
  const cropFaults = await checkCrops(file);
  const own = {
    clean: lintedPage.clean && cropFaults.length === 0,
    text: [lintedPage.text, ...cropFaults.map((f) => `crop: ${f}`)].filter(Boolean).join('\n'),
  };
  if (!findings)
    writeGate(dir, { ...gate, kind, pageStamp: pageStampOf(file), pageClean: own.clean });
  console.log(
    `wrote ${file} (${states.length} states, round ${gate.round}). The page was linted at ${views.map((w) => w + 'px').join(' and ')}:\n${own.text}`,
  );
  if (!own.clean) {
    console.error(
      'the page itself has findings: fix the generator (page.ts), then make the page again',
    );
    return 1;
  }
  console.log(
    'publish it once, with its pictures. The account is capped at 200 artifact publishes a day.',
  );
  return 0;
}

/**
 * Closes the round when the owner presses Done: `--comments` is a JSON list of her comments, each
 * with its state, text and what it says about the rules (see gate.ts).
 *
 * @param dir the results directory
 * @param flags `--comments file.json`, `--threads <n>` (the page's open comment threads)
 */
export function runRound(dir: string, flags: Map<string, string>): number {
  const comments = JSON.parse(readFileSync(need(flags, 'comments'), 'utf8')) as RoundComment[];
  const threads = Number(need(flags, 'threads'));
  if (!Number.isInteger(threads) || threads < 0) throw new Error('--threads is a count');
  const g = startRound(dir, comments, threads);
  console.log(`round ${g.round} is open: fix everything, run again, make the page, publish once`);
  return 0;
}

/** What the command line reaches outside this file: replaced in tests, which have no browser. */
export type Seams = {
  grab?: typeof capture;
  snap?: typeof snapshot;
  coverage?: typeof runCoverage;
  watch?: typeof watchStates;
};

/**
 * `check-page <file>`: lints any page (a plan, a report, a tooling page) at 402px and 1470px, and when it is clean
 * records its fingerprint so the Artifact hook lets exactly these bytes through. An edit makes it unlinted again.
 */
async function runCheckPage(file: string, grab: typeof capture): Promise<number> {
  const linted = await lintPage(file, grab);
  console.log(
    `The page was linted at ${PAGE_WIDTHS.map((w) => w + 'px').join(' and ')}:\n${linted.text}`,
  );
  recordStamp(hashOf(readFileSync(file)), linted.clean);
  if (!linted.clean) {
    console.error(
      'the page has findings: fix them, run check-page again, then publish this file unchanged',
    );
    return 1;
  }
  console.log('clean: publish this file unchanged (any edit needs another check-page)');
  return 0;
}

/**
 * One run of the command line.
 *
 * @param argv the arguments after the script's name
 * @param seams the browser, the snapshot, the coverage check and the watcher
 * @returns the exit code, or undefined for `run --watch`, which keeps the process alive
 */
export async function command(
  argv: string[],
  { grab = capture, snap = snapshot, coverage = runCoverage, watch = watchStates }: Seams = {},
): Promise<number | undefined> {
  const { flags, rest } = args(argv);
  try {
    if (rest[0] === 'run' && rest[1]) {
      const m = readManifest(rest[1]);
      const view = flags.get('views');
      const named = flags.get('only')?.split(',').filter(Boolean) ?? [];
      const inView = view ? statesInView(m, view) : [];
      if (view && !inView.length) throw new Error(`no ${view} state in ${rest[1]}`);
      const only =
        view && named.length ? named.filter((n) => inView.includes(n)) : view ? inView : named;
      if (view && named.length && !only.length)
        throw new Error(`none of ${named.join(', ')} is a ${view} state`);
      let code = await runStates(m, only, grab);
      // the new html is judged once every state is measured: not on a run of one state
      if (!only?.length && !flags.has('watch'))
        code = (await coverage(m, m.coverageNotShown)) || code;
      if (flags.has('watch')) {
        watch(m, grab);
        return undefined;
      }
      return code;
    }
    if (rest[0] === 'coverage' && rest[1]) {
      const m = readManifest(rest[1]);
      return await coverage(m, m.coverageNotShown);
    }
    if (rest[0] === 'snapshot') {
      const url = flags.get('url');
      const out = flags.get('out');
      if (!url || !out) throw new Error('snapshot needs --url <main app> and --out <file.html>');
      const steps = flags.get('steps') ? stepsOf(flags.get('steps') as string) : [];
      const html = await snap(
        addressOf(url),
        steps,
        Number(flags.get('width') ?? 402),
        Number(flags.get('height') ?? 874),
      );
      writeFileSync(out, html);
      console.log(`wrote ${out} (${html.length} bytes): edit only the feature in it`);
      return 0;
    }
    if (rest[0] === 'lint') return await runLint(flags, grab);
    if (rest[0] === 'page' && rest[1]) return await runPage(rest[1], flags, grab);
    if (rest[0] === 'check-page' && rest[1]) return await runCheckPage(rest[1], grab);
    if (rest[0] === 'round' && rest[1]) return runRound(rest[1], flags);
    console.error(`usage: see the header of ${import.meta.filename}`);
    return 2;
  } catch (e) {
    console.error((e as Error).message);
    return 2;
  }
}

/* v8 ignore start: the process's own exit */
if (isMain(import.meta.url)) {
  const code = await command(process.argv.slice(2));
  if (code !== undefined) process.exit(code);
}

/* v8 ignore stop */
