// Makes each mutant's run try the quickest test files first.
//
// A mutant's run stops at its first failing test. Vitest runs files it has timed slowest first.
// So a killing unit test waited behind minutes of browser tests. Order changes no verdict: a
// survivor still runs every covering test.
//
// Preloaded by the mutation actions (`NODE_OPTIONS=--import=…`), so no app sets anything. It acts
// only in a Stryker worker of an app that has Vitest.

import { statSync } from 'node:fs';
import path from 'node:path';
import { importFromApp } from '../lib/app.ts';
import { readText } from './report.ts';
import { must } from '../lib/must.ts';

export type Spec = { moduleId: string; project: { name: string; config: { sequence: { groupOrder: number } } } };
export type Last = { duration: number } | undefined;

type Sequencer = {
  prototype: { sort: (this: { ctx: { cache: Cache } }, files: Spec[]) => Promise<Spec[]> };
};
type Cache = { getTestSpecificationResult: (spec: Spec) => Last };

/** The first Vitest whose cache gives a file's last time by its specification. */
function oldest() {
  return '5.0.4';
}

/**
 * `files` in run order, within Vitest's own groups and projects: untimed ones first, smallest
 * first, then the quickest. A last failure gives no head start, as Vitest keeps a file marked
 * failed while later mutants skip that test.
 */
export function quickestFirst<S extends Spec>(files: S[], last: (spec: S) => Last, size: (spec: S) => number) {
  const ranks = new Map(
    files.map((spec) => {
      const result = last(spec);
      return [
        spec,
        {
          group: spec.project.config.sequence.groupOrder,
          project: spec.project.name,
          timed: result === undefined ? 0 : 1,
          cost: result === undefined ? size(spec) : result.duration,
        },
      ];
    }),
  );
  return [...files].sort((a, b) => {
    const [x, y] = [must(ranks.get(a)), must(ranks.get(b))];
    return x.group - y.group || x.project.localeCompare(y.project) || x.timed - y.timed || x.cost - y.cost;
  });
}

/**
 * Sets that order on the Vitest of the app at `root`, which Stryker's runner then uses. False when
 * the app has no Vitest, or one without the sequencer.
 */
export async function install(root: string, load: typeof importFromApp = importFromApp) {
  let vitest: { BaseSequencer?: Sequencer };
  try {
    vitest = (await load('vitest/node', root)) as { BaseSequencer?: Sequencer };
  } catch {
    return false;
  }
  const prototype = vitest.BaseSequencer?.prototype;
  if (typeof prototype?.sort !== 'function') return false;
  const original = prototype.sort;
  prototype.sort = async function (files) {
    const { cache } = this.ctx;
    // An older Vitest keeps its own order.
    if (typeof cache.getTestSpecificationResult !== 'function') return original.call(this, files);
    return quickestFirst(
      files,
      (spec) => cache.getTestSpecificationResult(spec),
      (spec) => statSync(spec.moduleId).size,
    );
  };
  return true;
}

/**
 * The self-test's check of the app at `root`. A Vitest too old to reorder would only make its runs
 * slow, so nothing else would say so.
 */
export async function checkOrder(root: string) {
  const pkg = JSON.parse(readText(path.join(root, 'package.json')) ?? '{}') as Record<string, object | undefined>;
  if (!['dependencies', 'devDependencies'].some((key) => 'vitest' in (pkg[key] ?? {}))) return 'skipped: no Vitest';
  if (!(await install(root))) throw new Error("the app's Vitest has no BaseSequencer to reorder");
  const installed = readText(path.join(root, 'node_modules/vitest/package.json')) ?? '{}';
  const { version = '' } = JSON.parse(installed) as { version?: string };
  if (version.localeCompare(oldest(), undefined, { numeric: true }) < 0) {
    throw new Error(`the app's Vitest ${version} can't be reordered: it needs ${oldest()} or newer`);
  }
  return 'set';
}

/** Whether this process is one of Stryker's workers, not a child one of its tests started. */
export function inStrykerWorker(argv1: string | undefined, env: Record<string, string | undefined>) {
  return env.STRYKER_MUTATOR_WORKER !== undefined && path.basename(argv1 ?? '') === 'child-process-proxy-worker.js';
}

if (inStrykerWorker(process.argv[1], process.env)) await install(process.cwd());
