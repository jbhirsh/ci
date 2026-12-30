// The layout lint on an app's visual run screens (ci#317). The sync puts this file in each web app's test
// folder beside axe-check.ts. Edit it in jbhirsh/ci, never in an app.
//
//   import { test } from './fixtures';
//   import { layoutAfterEach } from './layout-check';
//   layoutAfterEach(test);
//
// visual.spec.ts calls `layoutAfterEach`; coverage.spec.ts adds `layoutChecks` to the generated shots' checks.
//
// Unmarked findings fail the test. Mark exceptions `data-lint-ok="rule: reason"`, after the owner
// approved.

import { rmSync } from 'node:fs';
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

/** The check of a generated shot `layoutChecks` returns (visual-coverage/generate.ts's `Check`). */
export type LayoutShotCheck = {
  atEnd: true;
  watch: (page: Page) => void;
  find: (page: Page, name: string) => Promise<string>;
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

/** The lint in the ci checkout `ci`. */
const lintOf = async (ci: string): Promise<Run> =>
  (await import(pathToFileURL(path.join(ci, 'visual-review/layout-lint/visual-run.ts')).href)) as Run;

/**
 * The lint on the generated shots, once a screen and last, as its resize closes pop-ups. Off without
 * LAYOUT_LINT, or with LAYOUT_LINT_CRAWLED 'false' (layout-lint/setup).
 *
 * @param out where a failing screen's pictures and result go. A clean screen's are removed.
 */
export function layoutChecks(
  out: string,
  ci: string | undefined = process.env.LAYOUT_LINT,
  crawled: string | undefined = process.env.LAYOUT_LINT_CRAWLED,
): LayoutShotCheck[] {
  if (!ci || crawled === 'false') return [];
  // Read as each picture arrives: the page loads again for every shot, and an older load's bodies are gone.
  const pictures = new WeakMap<Page, Map<string, ReturnType<Received>>>();
  return [
    {
      atEnd: true,
      watch: (page) => {
        const seen = new Map<string, ReturnType<Received>>();
        pictures.set(page, seen);
        page.on('response', (r) => {
          if (r.request().resourceType() !== 'image' || !r.ok()) return;
          const type = r.headers()['content-type'] ?? 'image/png';
          seen.set(
            r.url(),
            r.body().then(
              (body) => ({ body, type }),
              () => undefined,
            ),
          );
        });
      },
      find: async (page, name) => {
        const run = await lintOf(ci);
        const dir = path.join(out, name);
        const found = await run.lintVisualState(page, name, dir, async (url) => pictures.get(page)?.get(url));
        if (!found) rmSync(dir, { recursive: true, force: true });
        return found ?? '';
      },
    },
  ];
}

/**
 * Lints each test's final page, failing with the findings; call once, atop the spec. Does nothing
 * without LAYOUT_LINT, a ci checkout (layout-lint/setup). Runs after the screenshot, so a failure never stops shot uploads.
 */
export function layoutAfterEach(test: LayoutTest, ci: string | undefined = process.env.LAYOUT_LINT): void {
  // Every picture the page receives, by address. The lint redraws in its own browser, where the
  // test's cross-origin picture stand-ins don't answer.
  const pictures = new WeakMap<Page, Map<string, Response>>();

  test.beforeEach(({ page }) => {
    if (!ci) return Promise.resolve();
    const seen = new Map<string, Response>();
    pictures.set(page, seen);
    page.on('response', (r) => {
      if (r.request().resourceType() === 'image') seen.set(r.url(), r);
    });
    return Promise.resolve();
  });

  test.afterEach(async ({ page }, info) => {
    // A test that already failed (or timed out) reports that; its page may be gone.
    if (!ci || info.status !== info.expectedStatus) return;
    addTime(info, EXTRA_MS);
    // visual-run.ts also lints under 200% text, wider spacing, doubled text, long names
    // (`data-lint-input`) and 320px. Those conditions run on phone screens only.
    const run = await lintOf(ci);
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
