// How many captures run at once. Each is a browser of its own (its screenshot is the slow part,
// and a browser per capture scales across cores, where tiles of one page do not) plus a decode of
// the picture in a worker, so the limit is the cores, held down by the memory a 4x picture of a
// tall page takes (a few hundred MB decoded). `LINT_JOBS` sets it.

import { availableParallelism } from 'node:os';

/** Captures at once: the cores, at most 4 unless `LINT_JOBS` says more. */
export const JOBS = Math.max(
  1,
  Number(process.env.LINT_JOBS) || Math.min(4, availableParallelism()),
);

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
