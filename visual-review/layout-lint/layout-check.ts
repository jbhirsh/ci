// The layout lint on an app's visual run screens (ci#317). The sync puts this file in each web app's test
// folder beside axe-check.ts. Edit it in jbhirsh/ci, never in an app.
//
//   import { test } from './fixtures';
//   import { layoutAfterEach } from './layout-check';
//   layoutAfterEach(test);
//
// Unmarked findings fail the test. Mark exceptions `data-lint-ok="rule: reason"`, after the owner
// approved.

import path from 'node:path';
import { pathToFileURL } from 'node:url';
import type { Page, Response } from '@playwright/test';

type TestInfo = {
  status?: string;
  expectedStatus: string;
  titlePath: string[];
  project: { name: string };
  timeout: number;
  setTimeout: (ms: number) => void;
  /** What the hooks have added to the test's limit (axe-check.ts adds to it too). */
  hookTime?: number;
  outputPath: (...parts: string[]) => string;
};
/** The part of Playwright's `test` this file needs: its beforeEach, and its afterEach, which also gets the test's info. */
export type LayoutTest = {
  beforeEach: (hook: (fixtures: { page: Page }) => Promise<void>) => void;
  afterEach: (hook: (fixtures: { page: Page }, info: TestInfo) => Promise<void>) => void;
};
type Received = (url: string) => Promise<{ body: Buffer; type: string } | undefined>;
type Run = {
  lintVisualState: (page: Page, title: string, out: string, received: Received) => Promise<string | null>;
};

/** Extra time a test gets for the lint's own captures (six fresh browsers at four times the pixels). */
const EXTRA_MS = 120_000;

/** Gives the test `ms` more, on top of what other hooks gave it. */
function addTime(info: TestInfo, ms: number): void {
  // info.timeout doesn't change after a hook's setTimeout. So each hook counts its extra
  // on the shared info, or one would replace another's.
  info.hookTime = (info.hookTime ?? 0) + ms;
  info.setTimeout(info.timeout + info.hookTime);
}

/**
 * Lints each test's final page, failing with the findings; call once, atop the spec. Does nothing
 * without LAYOUT_LINT, a ci checkout (layout-lint/setup). Runs after the screenshot, so a failure never stops shot uploads.
 */
export function layoutAfterEach(test: LayoutTest, ci: string | undefined = process.env.LAYOUT_LINT): void {
  // Every picture the page receives, by address. The lint redraws in its own browser, where the
  // test's cross-origin picture stand-ins don't answer.
  const pictures = new WeakMap<Page, Map<string, Response>>();

  test.beforeEach(async ({ page }) => {
    if (!ci) return;
    const seen = new Map<string, Response>();
    pictures.set(page, seen);
    page.on('response', (r) => {
      if (r.request().resourceType() === 'image') seen.set(r.url(), r);
    });
  });

  test.afterEach(async ({ page }, info) => {
    // A test that already failed (or timed out) reports that; its page may be gone.
    if (!ci || info.status !== info.expectedStatus) return;
    addTime(info, EXTRA_MS);
    // visual-run.ts also lints under 200% text, wider spacing, doubled text, long names
    // (`data-lint-input`) and 320px. Those conditions run on phone screens only.
    const run = (await import(pathToFileURL(path.join(ci, 'visual-review/layout-lint/visual-run.ts')).href)) as Run;
    const title = [info.project.name, ...info.titlePath.slice(1)].join(' ');
    const seen = pictures.get(page);
    const received: Received = async (url) => {
      const r = seen?.get(url);
      if (!r?.ok()) return undefined;
      return {
        body: await r.body().catch(() => Buffer.alloc(0)),
        type: r.headers()['content-type'] ?? 'image/png',
      };
    };
    const found = await run.lintVisualState(page, title, info.outputPath('layout-lint'), received);
    if (found) throw new Error(found);
  });
}
