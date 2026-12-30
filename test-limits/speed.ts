// How much slower than usual this runner is, so run.ts can stretch the unit limit (ci#483). The
// same tests take up to 1.8 times as long on GitHub's slower runners. A fixed piece of work shows
// which kind this is. It runs without the compiler, as most of a test's code does.

import { spawnSync } from 'node:child_process';

/** What the work takes on the runners the 100 ms limit was set on. */
export const REFERENCE_MS = 15;
/** The tests slow down less than the work does: its ratio to the reference is raised to this. */
const POWER = 0.7;
/** The most the limit stretches, so a stuck runner can't pass anything. */
export const MOST = 2;

/** Prints the milliseconds of new code and of short-lived objects, as one geometric mean. */
export const WORK = `
const median = (work) => {
  const times = [];
  for (let round = 0; round < 5; round++) {
    const from = performance.now();
    work(round);
    times.push(performance.now() - from);
  }
  return times.sort((a, b) => a - b)[2];
};
const fresh = (round) => {
  for (let f = 0; f < 300; f++) {
    const make = new Function('seed', 'const out = []; for (let i = 0; i < 60; i++) out.push({ id: "n" + (i + ' + f + ' + ' + round + '), tag: i % 3 ? "a" : "b", seed }); return out.filter((n) => n.tag === "a").map((n) => n.id).join(",").length;');
    make(f);
    make(f + 1);
  }
};
const churn = () => {
  let kept = [];
  for (let i = 0; i < 200000; i++) {
    kept.push({ a: i, b: 'x' + i, c: [i] });
    if (kept.length > 20000) kept = [];
  }
};
console.log(Math.sqrt(median(fresh) * median(churn)));
`;

/** The factor for a runner where the work takes `ms`: 1 or more, to two places. */
export function factorOf(ms: number): number {
  return Math.round(Math.min(MOST, Math.max(1, (ms / REFERENCE_MS) ** POWER)) * 100) / 100;
}

/** Times the work in a Node of its own. Null when that prints no time. */
export function workTime(work = WORK): number | null {
  // a preload given to this Node can't load without the compiler, as a `.ts` one needs WebAssembly
  const env = { ...process.env, NODE_OPTIONS: '' };
  const { status, stdout } = spawnSync(process.execPath, ['--jitless', '-e', work], { encoding: 'utf8', env });
  const ms = Number(stdout);
  return status === 0 && ms > 0 ? ms : null;
}

/** This runner's factor, or 1 with a warning when it can't be measured. */
export function speedFactor(time: () => number | null = workTime, log: (text: string) => void = console.log): number {
  const ms = time();
  if (ms === null) {
    log('::warning::test-limits: could not time this runner, so the limit is not stretched.');
    return 1;
  }
  const factor = factorOf(ms);
  log(`test-limits: this runner's work took ${Math.round(ms)} ms, a factor of ${factor}`);
  return factor;
}
