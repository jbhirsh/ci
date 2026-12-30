// `run`: three passes over every manifest state (ci#250): lint mock, lint build, diff the pair. Missing and extra
// items count as drift.
//
//   node <ci clone>/visual-review/layout-lint/cli.ts run states.json [--only <state>] [--views phone|desktop] [--watch]
//
// states.json: { "out": "results", "states": [ { "name": "normal", "url": "http://localhost:4173/x", "mock":
// "mocks/x.html", "steps": [...], "width": 402, "height": 874 } ] }

import { readFileSync, watch } from 'node:fs';
import path from 'node:path';
import type { capture } from './capture.ts';
import type { Step } from './types.ts';
import { checkAcknowledged } from './coverage.ts';
import type { Manifest } from './manifest.ts';
import { alikeOf, gateOf, stamp, writeGate } from './gate.ts';
import { failed, printed } from './report.ts';
import { lintState } from './state.ts';
import { must } from '../../lib/must.ts';

const isSteps = (v: unknown): v is Step[] | undefined => v === undefined || Array.isArray(v);
const text = (v: unknown) => typeof v === 'string' && v.length > 0;

type State = Manifest['states'][number];

/** Throws unless a state has a name, a url and well formed steps. */
function requireAddress(file: string, s: State | null): asserts s is State {
  if (!s || !text(s.name) || !text(s.url) || !isSteps(s.steps) || !isSteps(s.mockSteps) || !isSteps(s.mainSteps))
    throw new Error(`${file}: every state needs a "name" and a "url"`);
}

const isTexts = (v: unknown) => Array.isArray(v) && v.every(text);

/** Throws on a selector, scheme or main address of the wrong shape. */
function requireShapes(file: string, s: State) {
  if ((s.scope !== undefined && !text(s.scope)) || (s.mockScope !== undefined && !text(s.mockScope)))
    throw new Error(`${file}: "scope" and "mockScope" are css selectors, in state "${s.name}"`);
  for (const key of ['feature', 'mainFeature'] as const)
    if (s[key] !== undefined && !isTexts(s[key]))
      throw new Error(`${file}: "${key}" is a list of css selectors, in state "${s.name}"`);
  const scheme: unknown = s.scheme;
  if (scheme !== undefined && scheme !== 'dark' && scheme !== 'light')
    throw new Error(`${file}: "scheme" is "dark" or "light", in state "${s.name}"`);
}

/** Throws on a mock with nothing to hold it to, or a state with neither a mock nor a reason. */
function requireMock(file: string, s: State) {
  if (s.main !== undefined && !text(s.main))
    throw new Error(`${file}: "main" is the address of the app as main has it, in state "${s.name}"`);
  if (s.mock && !text(s.main))
    throw new Error(
      `${file}: "${s.name}" has a mock and no "main": the mock is held to main outside the feature, so set "main" to the running main app's address`,
    );
  // A mockless state says why in `"notChecked"`, after searching threads' files and branches; the
  // page shows it.
  if (!s.mock && !text(s.notChecked)) throw new Error(`${file}: "${s.name}" has no "mock" and no "notChecked" reason`);
}

/** A manifest from its file; `out` is relative to the file. */
export function readManifest(file: string): Manifest {
  const m = JSON.parse(readFileSync(file, 'utf8')) as Partial<Manifest> | null;
  if (!m || !text(m.out) || !Array.isArray(m.states) || m.states.length === 0)
    throw new Error(`${file} is not a states file: it needs "out" and a list of "states"`);
  const seen = new Set<string>();
  for (const s of m.states as (State | null)[]) {
    requireAddress(file, s);
    requireShapes(file, s);
    if (seen.has(s.name)) throw new Error(`${file}: the state "${s.name}" is there twice`);
    seen.add(s.name);
    requireMock(file, s);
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
 * State names in one view: `phone` is up to 768px wide, `desktop` wider. Run phone first, to fix while desktop is
 * built; it can publish early (`page <dir> --views phone`).
 */
export function statesInView(m: Manifest, view: string): string[] {
  if (view !== 'phone' && view !== 'desktop') throw new Error('--views is phone or desktop');
  return m.states.filter((s) => (s.width ?? 402) <= PHONE_VIEW_MAX === (view === 'phone')).map((s) => s.name);
}

/**
 * Runs the states (all, or those in `only`), stamps and prints findings.
 *
 * @param m the manifest
 * @param only state names; all when empty
 * @param grab capture, replaced in tests
 * @returns 1 if any state has an unmarked finding
 */
export async function runStates(m: Manifest, only: string[] = [], grab?: typeof capture): Promise<number> {
  const picked = m.states.filter((s) => only.length === 0 || only.includes(s.name));
  const unknown = only.filter((n) => !m.states.some((s) => s.name === n));
  if (unknown.length) throw new Error(`no such state: ${unknown.join(', ')}`);
  let code = 0;
  // states are captured in parallel (limit.ts caps browsers), then printed and stamped in manifest
  // order
  const running = picked.map((s) => {
    const p = lintState({ ...s, out: m.out, drift: !!s.mock }, grab);
    p.catch(() => undefined);
    return p;
  });
  for (const [n, { notChecked, ...s }] of picked.entries()) {
    const result = await running[n];
    console.log(`${s.name}\n${printed(must(result).findings, must(result).checked)}`);
    if (failed(must(result).findings)) code = 1;
    const g = gateOf(m.out);
    if (notChecked && !s.mock) g.notChecked[s.name] = notChecked;
    else Reflect.deleteProperty(g.notChecked, s.name);
    writeGate(m.out, g);
  }
  // Stamped in `gate.json`, so the generator knows what is current.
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
/**
 * Runs a state again each time a local file it names changes, until the process ends. `--watch`
 * reruns on file events, never a timer.
 */
export function watchStates(m: Manifest, grab?: typeof capture): void {
  for (const s of m.states) {
    for (const f of [localFile(s.url), localFile(s.mock)]) {
      if (!f) continue;
      let busy = false;
      const rerun = async () => {
        if (busy) return;
        busy = true;
        try {
          await runStates(m, [s.name], grab);
        } catch (e) {
          console.error(`${s.name}: ${(e as Error).message}`);
        } finally {
          busy = false;
        }
      };
      watch(f, () => void rerun());
    }
  }
  console.log('watching the local pages of each state: Ctrl-C to stop');
}
/* v8 ignore stop */
