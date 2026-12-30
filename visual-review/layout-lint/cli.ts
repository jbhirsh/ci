// The layout lint (ci#250), run from the ci clone against a running page:
//
//     node <ci clone>/visual-review/layout-lint/cli.ts lint --url <url> --name <state> --out <dir>
//          [--steps steps.json] [--mock <url> --mock-steps mock-steps.json] [--scale 12,14,16] [--scope <css selector of an open dialog>]
//          [--width 1470 --height 956] (a desktop screen; --mock-width and --mock-height when the mock differs)
//     node <ci clone>/visual-review/layout-lint/cli.ts run states.json [--only <state>[,<state>]] [--views phone|desktop] [--watch]
//     node <ci clone>/visual-review/layout-lint/cli.ts coverage states.json
//     node <ci clone>/visual-review/layout-lint/cli.ts page <dir> [--title <title>] [--kind mock|build|screens] [--findings] [--views phone|desktop]
//     node <ci clone>/visual-review/layout-lint/cli.ts snapshot --url <main's running app> --out mock.html [--steps steps.json] [--width 402 --height 874]
//     node <ci clone>/visual-review/layout-lint/cli.ts check-page <page.html>
//     node <ci clone>/visual-review/layout-lint/cli.ts round <dir> --comments comments.json --threads <n>
//
// A mark covers its own element and its enclosing control. So mark each icon or its control, never a plain wrapper.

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
import { alikeOf, gateOf, problems, readGate, stamp, startRound, stateRound, writeGate } from './gate.ts';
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
import { must } from '../../lib/must.ts';

export function args(argv: string[]) {
  const flags = new Map<string, string>();
  const rest: string[] = [];
  for (let i = 0; i < argv.length; i++) {
    // a flag with no value (`--findings`, `--watch`) is one followed by another flag or nothing
    if (must(argv[i]).startsWith('--'))
      flags.set(must(argv[i]).slice(2), argv[i + 1]?.startsWith('--') ? '' : (argv[++i] ?? ''));
    else rest.push(must(argv[i]));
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
  if (!Number.isInteger(n) || n < 100 || n > 4000) throw new Error(`--${name} is a size in px between 100 and 4000`);
  return n;
}

/**
 * `--scope` drops the header, so mock-check's checklist lists only the scope. "(mock)" findings
 * fail the pair too. Nothing measured fails loudly.
 */
export async function runLint(flags: Map<string, string>, grab: typeof capture = capture): Promise<number> {
  const scale = flags.get('scale')?.split(',').map(Number);
  if (scale?.some((n) => !Number.isFinite(n))) throw new Error('--scale is sizes in px, like 12,14,16');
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
          steps: must(STEPS['Matches the mock']),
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
      // words are cut through however large their cell; a tenth-screen panel or row is a place, not a piece
      .filter((i) => i.box.w * i.box.h < (i.kind === 'text' ? 0.35 : 0.1) * s.width * s.height)
      // what lies partly under the feature (a header behind a menu) is hidden, so no crop is cut round it
      .filter((i) => touchesFeature(s, i) || !underFeature(s, i))
      .map((i) => ({ x: round(i.box.x), y: round(i.box.y), w: round(i.box.w), h: round(i.box.h) }))
  );
}

/**
 * A picture's size in its screen's CSS pixels, from the PNG header (width ratio is the pixel ratio). A
 * frame-cropped mock is shorter than its measured screen; the page seats it at the bottom.
 */
function pictureSize(dir: string, file: string, screenWidth: number): { width: number; height: number } | undefined {
  try {
    const head = readFileSync(path.join(dir, file)).subarray(16, 24);
    const w = head.readUInt32BE(0);
    const h = head.readUInt32BE(4);
    return w > 0 && screenWidth > 0 ? { width: w / (w / screenWidth), height: h / (w / screenWidth) } : undefined;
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
      mock: r.mock && r.mockFile ? { file: r.mockFile, ...size(r.mock), ...shown(r.mock, r.mockFile) } : undefined,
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
                steps: must(STEPS['Matches the mock']),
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
    .map((r) => `${r.name}\n${printed([...findingsFor(r), ...(cross.get(r.name) ?? [])], r.checked)}`)
    .join('\n\n');
  return { states, lintOutput };
}

const KINDS = ['mock', 'build', 'screens'] as const;

/**
 * Writes the page from current results (gate.ts): review page if all findings are resolved, else
 * findings page.
 *
 * @param dir results directory
 * @param flags `--kind mock|build|screens` (default screens), `--title`
 * @returns 1, naming what is stale, if not writable yet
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
  // the owner marks open findings fix or not fixing, before any agent is told. Only untrustworthy
  // results (stale, never run) stop the page. With open findings it has no marker, so the publish
  // hook never takes it for a review.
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
  // the page's own crops are measured too: one past its picture or cutting a neighboring control is the generator's
  // fault
  const cropFaults = await checkCrops(file);
  const own = {
    clean: lintedPage.clean && cropFaults.length === 0,
    text: [lintedPage.text, ...cropFaults.map((f) => `crop: ${f}`)].filter(Boolean).join('\n'),
  };
  if (!findings) writeGate(dir, { ...gate, kind, pageStamp: pageStampOf(file), pageClean: own.clean });
  console.log(
    `wrote ${file} (${states.length} states, round ${gate.round}). The page was linted at ${views.map((w) => w + 'px').join(' and ')}:\n${own.text}`,
  );
  if (!own.clean) {
    console.error('the page itself has findings: fix the generator (page.ts), then make the page again');
    return 1;
  }
  console.log('publish it once, with its pictures. The account is capped at 200 artifact publishes a day.');
  return 0;
}

/**
 * Closes the round on the owner's Done. `--comments` is a JSON list of her comments, each with
 * state, text and rule meaning (gate.ts).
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
 * `check-page <file>`: lints any page at 402px and 1470px. When clean, records its fingerprint so the Artifact
 * hook passes exactly these bytes. An edit unlints it.
 */
async function runCheckPage(file: string, grab: typeof capture): Promise<number> {
  const linted = await lintPage(file, grab);
  console.log(`The page was linted at ${PAGE_WIDTHS.map((w) => w + 'px').join(' and ')}:\n${linted.text}`);
  recordStamp(hashOf(readFileSync(file)), linted.clean);
  if (!linted.clean) {
    console.error('the page has findings: fix them, run check-page again, then publish this file unchanged');
    return 1;
  }
  console.log('clean: publish this file unchanged (any edit needs another check-page)');
  return 0;
}

type Flags = ReturnType<typeof args>['flags'];

/** The states of the manifest a run is asked for: all, those of one view, those named, or both. */
function chosen(m: ReturnType<typeof readManifest>, flags: Flags, file: string): string[] {
  const view = flags.get('views');
  const named = flags.get('only')?.split(',').filter(Boolean) ?? [];
  if (!view) return named;
  const inView = statesInView(m, view);
  if (!inView.length) throw new Error(`no ${view} state in ${file}`);
  if (!named.length) return inView;
  const only = named.filter((n) => inView.includes(n));
  if (!only.length) throw new Error(`none of ${named.join(', ')} is a ${view} state`);
  return only;
}

/** `run` does mock, build and cross passes (run.ts). */
async function runCommand(file: string, flags: Flags, { grab, coverage, watch }: Required<Omit<Seams, 'snap'>>) {
  const m = readManifest(file);
  const only = chosen(m, flags, file);
  let code = await runStates(m, only, grab);
  // the new html is judged once every state is measured: not on a run of one state
  if (!only.length && !flags.has('watch')) code = (await coverage(m, m.coverageNotShown)) || code;
  if (!flags.has('watch')) return code;
  watch(m, grab);
  return undefined;
}

/** Freezes main's html as the mock's start: edit only the feature, and name main as "main". */
async function snapshotCommand(flags: Flags, snap: typeof snapshot): Promise<number> {
  const url = flags.get('url');
  const out = flags.get('out');
  if (!url || !out) throw new Error('snapshot needs --url <main app> and --out <file.html>');
  const given = flags.get('steps');
  const steps = given ? stepsOf(given) : [];
  const html = await snap(addressOf(url), steps, Number(flags.get('width') ?? 402), Number(flags.get('height') ?? 874));
  writeFileSync(out, html);
  console.log(`wrote ${out} (${html.length} bytes): edit only the feature in it`);
  return 0;
}

/** The command named, or undefined when what's given is no command. */
async function dispatch(
  [command, target]: string[],
  flags: Flags,
  { grab, snap, coverage, watch }: Required<Seams>,
): Promise<{ code: number | undefined } | undefined> {
  if (command === 'run' && target) return { code: await runCommand(target, flags, { grab, coverage, watch }) };
  if (command === 'coverage' && target) {
    const m = readManifest(target);
    return { code: await coverage(m, m.coverageNotShown) };
  }
  if (command === 'snapshot') return { code: await snapshotCommand(flags, snap) };
  // `lint` takes a 4x picture at 402px and runs every rule, plus build-against-mock with
  // `--mock`. It writes `<state>-lint.json`, `-build.png` and `-mock.png`, exiting 1 on unmarked
  // findings.
  if (command === 'lint') return { code: await runLint(flags, grab) };
  // `page` turns `<dir>`'s `*-lint.json` into `index.html`; publish it with the Artifact tool,
  // pictures as `files`. Deliberate differences (`data-lint-ok="rule: reason"`) list as
  // "deliberate".
  if (command === 'page' && target) return { code: await runPage(target, flags, grab) };
  // `check-page` and `round` feed gate-hook.ts and gate.ts.
  if (command === 'check-page' && target) return { code: await runCheckPage(target, grab) };
  if (command === 'round' && target) return { code: runRound(target, flags) };
  return undefined;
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
    const ran = await dispatch(rest, flags, { grab, snap, coverage, watch });
    if (ran) return ran.code;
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
