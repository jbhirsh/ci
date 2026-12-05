// The layout lint (ci#250), run from the ci clone against a running page:
//
//   node <ci clone>/visual-review/layout-lint/cli.ts lint --url <url> --name <state> --out <dir>
//        [--steps steps.json] [--mock <url> --mock-steps mock-steps.json] [--scale 12,14,16] [--scope <css selector of an open dialog>]
//        [--width 1470 --height 956] (a desktop screen; --mock-width and --mock-height when the mock differs)
//   node <ci clone>/visual-review/layout-lint/cli.ts page <dir> [--title <title>]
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

import { mkdirSync, readdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { capture, stepsOf } from './capture.ts';
import { pageHtml } from './page.ts';
import type { PageState } from './page.ts';
import { failed, printed, rows } from './report.ts';
import { checkCount } from './rules.ts';
import { findingsFor, readResult } from './result.ts';
import type { LintResult } from './result.ts';
import type { Screen } from './types.ts';

export function args(argv: string[]) {
  const flags = new Map<string, string>();
  const rest: string[] = [];
  for (let i = 0; i < argv.length; i++) {
    if (argv[i].startsWith('--')) flags.set(argv[i].slice(2), argv[++i] ?? '');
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

/** An empty page (a dev server's error overlay, a wrong url) would otherwise pass with no checks. */
function nothingMeasured(screen: Screen, what: string) {
  if (screen.items.length === 0)
    throw new Error(`nothing was measured in ${what}: is the page up, and is --scope right?`);
}

export async function runLint(
  flags: Map<string, string>,
  grab: typeof capture = capture,
): Promise<number> {
  const name = need(flags, 'name');
  if (!/^[\w-]+$/.test(name)) throw new Error(`--name is letters, digits, - and _`);
  const out = need(flags, 'out');
  mkdirSync(out, { recursive: true });
  const scale = flags.get('scale')?.split(',').map(Number);
  if (scale?.some((n) => !Number.isFinite(n)))
    throw new Error('--scale is sizes in px, like 12,14,16');
  const build = await grab(
    need(flags, 'url'),
    flags.has('steps') ? stepsOf(flags.get('steps') as string) : [],
    sizeOf(flags, 'width'),
    sizeOf(flags, 'height'),
    undefined,
    flags.get('scope'),
  );
  nothingMeasured(build.screen, 'the build');
  const result: LintResult = {
    name,
    findings: [],
    checked: checkCount(build.screen),
    scale,
    build: build.screen,
    // the pictures are the lint's own (4x), never the pair's 402px dark screenshots mock-check reads
    buildFile: `${name}-lint-build.png`,
  };
  writeFileSync(path.join(out, result.buildFile), build.png);
  if (flags.has('mock')) {
    const mock = await grab(
      flags.get('mock') as string,
      flags.has('mock-steps') ? stepsOf(flags.get('mock-steps') as string) : [],
      sizeOf(flags, 'mock-width') ?? sizeOf(flags, 'width'),
      sizeOf(flags, 'mock-height') ?? sizeOf(flags, 'height'),
      undefined,
      flags.get('mock-scope') ?? flags.get('scope'),
    );
    nothingMeasured(mock.screen, 'the mock');
    result.mock = mock.screen;
    result.mockFile = `${name}-lint-mock.png`;
    writeFileSync(path.join(out, result.mockFile), mock.png);
    result.checked += checkCount(mock.screen) + mock.screen.items.length * 4;
  }
  result.findings = findingsFor(result);
  writeFileSync(path.join(out, `${name}-lint.json`), JSON.stringify(result, null, 1));
  console.log(printed(result.findings, result.checked));
  return failed(result.findings) ? 1 : 0;
}

/** The page's states from a directory of results. */
export function statesOf(dir: string): { states: PageState[]; lintOutput: string } {
  const files = readdirSync(dir)
    .filter((f) => f.endsWith('-lint.json'))
    .sort();
  if (files.length === 0) throw new Error(`${dir} has no *-lint.json: run the lint first`);
  const results = files.map((f) => readResult(path.join(dir, f)));
  const states = results.map((r): PageState => {
    const size = (s: Screen) => ({ width: s.width, height: s.height });
    return {
      name: r.name,
      mock: r.mock && r.mockFile ? { file: r.mockFile, ...size(r.mock) } : undefined,
      build: { file: r.buildFile, ...size(r.build) },
      rows: rows(findingsFor(r), r.build, r.mock, r.checked),
    };
  });
  const lintOutput = results
    .map((r) => `${r.name}\n${printed(findingsFor(r), r.checked)}`)
    .join('\n\n');
  return { states, lintOutput };
}

export function runPage(dir: string, flags: Map<string, string>): number {
  const { states, lintOutput } = statesOf(dir);
  const html = pageHtml({ title: flags.get('title') ?? 'Mock vs build', states, lintOutput });
  writeFileSync(path.join(dir, 'index.html'), html);
  console.log(
    `wrote ${path.join(dir, 'index.html')} (${states.length} states): publish it with its pictures`,
  );
  return 0;
}

/* v8 ignore start: the command line */
if (import.meta.main) {
  const { flags, rest } = args(process.argv.slice(2));
  try {
    const code =
      rest[0] === 'lint'
        ? await runLint(flags)
        : rest[0] === 'page' && rest[1]
          ? runPage(rest[1], flags)
          : (console.error(`usage: see the header of ${import.meta.filename}`), 2);
    process.exit(code);
  } catch (e) {
    console.error((e as Error).message);
    process.exit(2);
  }
}

/* v8 ignore stop */
