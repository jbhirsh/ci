// Playwright's Page must be usable as the crawl's `Page`, or apps couldn't pass theirs. The
// assignment below is checked by `npm run typecheck`.
import { expect, it } from 'vitest';
import type { Page as Real } from 'playwright';
import type { Page } from './crawl.ts';

const assignable = (real: Real): Page & { url(): string } => real;

it("takes Playwright's Page", () => {
  expect(typeof assignable).toBe('function');
});
