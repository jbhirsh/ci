// Concurrent captures. Each is a browser (screenshots are slow, and browsers scale across cores)
// plus a worker decode. Cores and memory limit it: a tall 4x picture decodes to hundreds of MB.
// `LINT_JOBS` sets it.

import { availableParallelism } from 'node:os';

/** Captures at once: the cores, at most 4 unless `LINT_JOBS` says more. */
export const JOBS = Math.max(1, Number(process.env.LINT_JOBS) || Math.min(4, availableParallelism()));

const waiting: (() => void)[] = [];
let running = 0;

/** Runs `task` once fewer than `JOBS` others are running, in the order asked. */
export async function limited<T>(task: () => Promise<T>): Promise<T> {
  if (running >= JOBS) await new Promise<void>((go) => waiting.push(go));
  running++;
  try {
    return await task();
  } finally {
    running--;
    waiting.shift()?.();
  }
}
