// Playwright's own Page must be usable as the crawl's `Page`, or an app's page
// could not be handed to it: the assignment below is the check, made by the
// type check (npm run typecheck).
import { expect, it } from 'vitest';
import type { Page as Real } from 'playwright';
import type { Page } from './crawl.ts';

const assignable = (real: Real): Page & { url(): string } => real;

it("takes Playwright's Page", () => {
  expect(typeof assignable).toBe('function');
});
