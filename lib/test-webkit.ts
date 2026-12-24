// Every test's `webkit.launch()` closes by killing (lib/webkit.ts), so no test hangs on close.
// The mock runs only in a test file that imports playwright, which is slow to load.
// Not under Stryker: there, each browser test would cover the helper.
//
// A browser a test launches through the helper and leaves running is killed when the test ends. A
// mutant that breaks close would otherwise fill the runner's memory with browsers.
import { afterEach, beforeEach, vi } from 'vitest';
import { launchKillable, running } from './webkit.ts';

let earlier = new Set<{ kill(): Promise<void> }>();
beforeEach(() => {
  earlier = new Set(running);
});
afterEach(async () => {
  const left = [...running].filter((server) => !earlier.has(server));
  await Promise.all(left.map((server) => server.kill()));
  for (const server of left) running.delete(server);
});

vi.mock('playwright', async (importOriginal) => {
  const real = await importOriginal<typeof import('playwright')>();
  if (process.env.STRYKER_MUTATOR_WORKER === undefined) {
    real.webkit.launch = (options) => launchKillable(real.webkit, options);
  }
  return real;
});
