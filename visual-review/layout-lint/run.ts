// `run`: the three passes over every state of a manifest (ci#250). Each state names its build page
// and, when it has one, its approved mock; `run` lints the mock, lints the build and diffs the pair
// (missing and extra items count as drift), writes each state's result and pictures and stamps
// them in `gate.json`, so the page generator can tell a result that is still current.
//
//   node <ci clone>/visual-review/layout-lint/cli.ts run states.json [--only <state>] [--views phone|desktop] [--watch]
//
// states.json:
//   { "out": "results", "states": [ { "name": "normal", "url": "http://localhost:4173/x",
//       "mock": "mocks/x.html", "steps": [...], "width": 402, "height": 874 } ] }
// A mock of one component (the keywords panel, a sheet) names it: `"scope": "<css selector>"`
// is the component in the build and `"mockScope"` its selector in the mock when that differs; the
// pictures and the measures of both are cut to that component, so the pair is compared part for
// part. A mock much smaller than its build, with no scope, fails with "set a scope".
// A state with no mock says why in `"notChecked": "<reason>"` (after the threads' files and
// branches were searched); the page shows that it was not checked.
// `--only` runs one state again; `--watch` runs a state again as soon as a local file it names (its
// mock or build page) changes, by file events, never a timer.

import { readFileSync, watch } from 'node:fs';
import path from 'node:path';
import type { capture, Step } from './capture.ts';
import { checkAcknowledged } from './coverage.ts';
import { alikeOf, gateOf, stamp, writeGate } from './gate.ts';
import { failed, printed } from './report.ts';
import { lintState } from './state.ts';
import type { StateInput } from './state.ts';

export type ManifestState = Omit<StateInput, 'out' | 'drift'> & { notChecked?: string };
export type Manifest = {
  out: string;
  states: ManifestState[];
  /** new html no screen can show: its name and why (coverage.ts) */
  coverageNotShown?: Record<string, string>;
};

const isSteps = (v: unknown): v is Step[] | undefined => v === undefined || Array.isArray(v);
const text = (v: unknown) => typeof v === 'string' && v.length > 0;

/** A manifest from its file; `out` is relative to the file. */
export function readManifest(file: string): Manifest {
  const m = JSON.parse(readFileSync(file, 'utf8')) as Partial<Manifest> | null;
  if (!m || !text(m.out) || !Array.isArray(m.states) || m.states.length === 0)
    throw new Error(`${file} is not a states file: it needs "out" and a list of "states"`);
  const seen = new Set<string>();
  for (const s of m.states) {
    if (
      !s ||
      !text(s.name) ||
      !text(s.url) ||
      !isSteps(s.steps) ||
      !isSteps(s.mockSteps) ||
      !isSteps(s.mainSteps)
    )
      throw new Error(`${file}: every state needs a "name" and a "url"`);
    if (
      (s.scope !== undefined && !text(s.scope)) ||
      (s.mockScope !== undefined && !text(s.mockScope))
    )
      throw new Error(`${file}: "scope" and "mockScope" are css selectors, in state "${s.name}"`);
    for (const key of ['feature', 'mainFeature'] as const)
      if (s[key] !== undefined && !(Array.isArray(s[key]) && s[key].every(text)))
        throw new Error(`${file}: "${key}" is a list of css selectors, in state "${s.name}"`);
    if (s.scheme !== undefined && s.scheme !== 'dark' && s.scheme !== 'light')
      throw new Error(`${file}: "scheme" is "dark" or "light", in state "${s.name}"`);
    if (seen.has(s.name)) throw new Error(`${file}: the state "${s.name}" is there twice`);
    seen.add(s.name);
    if (s.main !== undefined && !text(s.main))
      throw new Error(
        `${file}: "main" is the address of the app as main has it, in state "${s.name}"`,
      );
    if (s.mock && !text(s.main))
      throw new Error(
        `${file}: "${s.name}" has a mock and no "main": the mock is held to main outside the feature, so set "main" to the running main app's address`,
      );
    if (!s.mock && !text(s.notChecked))
      throw new Error(`${file}: "${s.name}" has no "mock" and no "notChecked" reason`);
  }
  return {
    out: path.resolve(path.dirname(file), m.out as string),
    states: m.states,
    coverageNotShown: checkAcknowledged(file, (m as Manifest).coverageNotShown),
  };
}

/** The local file a page address names, or undefined for a server's. */
export function localFile(address: string | undefined): string | undefined {
  if (!address || /^https?:/.test(address)) return undefined;
  return address.startsWith('file://') ? new URL(address).pathname : path.resolve(address);
}

/** The widest a phone screen is: the apps switch to their desktop layout from 769px. */
const PHONE_VIEW_MAX = 768;

/**
 * The names of the states in one view: `phone` is the screens up to 768px wide, `desktop` the wider ones. A run of
 * one view first reports the phone screens, which are fixed and run again while the desktop ones are still being
 * built, and the phone page can be published early (`page <dir> --views phone`).
 */
export function statesInView(m: Manifest, view: string): string[] {
  if (view !== 'phone' && view !== 'desktop') throw new Error('--views is phone or desktop');
  return m.states
    .filter((s) => (s.width ?? 402) <= PHONE_VIEW_MAX === (view === 'phone'))
    .map((s) => s.name);
}

/**
 * Runs the states (all, or the ones in `only`), stamps them and prints each one's findings.
 *
 * @param m the manifest
 * @param only state names to run; every state when empty
 * @param grab the capture, replaced in tests
 * @returns 1 when any state has a finding that is not a marked exception
 */
export async function runStates(
  m: Manifest,
  only: string[] = [],
  grab?: typeof capture,
): Promise<number> {
  const picked = m.states.filter((s) => only.length === 0 || only.includes(s.name));
  const unknown = only.filter((n) => !m.states.some((s) => s.name === n));
  if (unknown.length) throw new Error(`no such state: ${unknown.join(', ')}`);
  let code = 0;
  // every state is captured at once (limit.ts holds the browsers to the cores); what each one
  // says is printed and stamped in the manifest's order, as when they ran one after another
  const running = picked.map((s) => {
    const p = lintState({ ...s, out: m.out, drift: !!s.mock }, grab);
    p.catch(() => undefined);
    return p;
  });
  for (const [n, { notChecked, ...s }] of picked.entries()) {
    const result = await running[n];
    console.log(`${s.name}\n${printed(result.findings, result.checked)}`);
    if (failed(result.findings)) code = 1;
    const g = gateOf(m.out);
    if (notChecked && !s.mock) g.notChecked[s.name] = notChecked;
    else delete g.notChecked[s.name];
    writeGate(m.out, g);
  }
  stamp(
    m.out,
    picked.map((s) => s.name),
  );
  // the same component across screens, once every state is measured
  for (const [name, found] of alikeOf(m.out)) {
    if (!found.length) continue;
    console.log(`across screens, ${name}\n${printed(found, found.length)}`);
    if (failed(found)) code = 1;
  }
  return code;
}

/* v8 ignore start: waits on file events */
/** Runs a state again each time a local file it names changes, until the process ends. */
export function watchStates(m: Manifest, grab?: typeof capture): void {
  for (const s of m.states) {
    for (const f of [localFile(s.url), localFile(s.mock)]) {
      if (!f) continue;
      let busy = false;
      watch(f, async () => {
        if (busy) return;
        busy = true;
        try {
          await runStates(m, [s.name], grab);
        } catch (e) {
          console.error(`${s.name}: ${(e as Error).message}`);
        } finally {
          busy = false;
        }
      });
    }
  }
  console.log('watching the local pages of each state: Ctrl-C to stop');
}
/* v8 ignore stop */
