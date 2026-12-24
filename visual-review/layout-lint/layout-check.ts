// The layout lint on the screens of an app's visual run (ci#317). jbhirsh/ci's sync puts this one
// file into each web app's test folder beside axe-check.ts (sync/manifest.json): edit it here,
// never there. On the page a visual test ends on, it runs the layout lint's rules (contrast of
// field edges, line length, text sizes, gaps on the scale, the gutter, centring, tap areas, the
// copy lint) at the test's size and theme, and again under each harder condition (200% text,
// wider spacing, text twice as long, a long typed name where the app marks one
// `data-lint-input`, a 320px screen), and fails the test with every finding that is not a marked
// exception (`data-lint-ok="rule: reason"`, after the owner approved it).
//
//   import { test } from './fixtures';
//   import { layoutAfterEach } from './layout-check';
//   layoutAfterEach(test);
//
// A desktop's screens are held to fewer rules (visual-run.ts's DESKTOP_RULES).
//
// The lint itself lives in jbhirsh/ci (visual-review/layout-lint/visual-run.ts), so it runs only
// where the job names a ci checkout with its packages in LAYOUT_LINT (the
// jbhirsh/ci/visual-review/layout-lint/setup action sets it); anywhere else this does nothing. It runs in
// afterEach, after the test's screenshot, so a failing lint never stops the shots the visual run
// uploads, and it adds two minutes to the test's time limit for its own captures.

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
  // Playwright's info.timeout keeps the test's own limit after a hook's setTimeout, so hooks that each
  // add to it would replace each other's extra: each counts what it adds on the info they share.
  info.hookTime = (info.hookTime ?? 0) + ms;
  info.setTimeout(info.timeout + info.hookTime);
}

/**
 * Lints the page every test in this file ends on, and fails the test with the lint's findings.
 * Call it once, at the top of the spec file.
 */
export function layoutAfterEach(test: LayoutTest, ci: string | undefined = process.env.LAYOUT_LINT): void {
  // Every picture the page receives, by its address: the lint draws the screen again in a browser of
  // its own, where the test's stand-ins for pictures from other origins don't answer.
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
