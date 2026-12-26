import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { ESLint } from 'eslint';
import tseslint from 'typescript-eslint';
import { beforeAll, describe, expect, it } from 'vitest';
import playwrightTyped from './playwright-typed.js';

const PAGE = 'declare const page: { goto(url: string): Promise<void> };\n';

/** The lines each probe file was flagged on, by its path. */
const flagged = new Map<string, number[]>();

beforeAll(async () => {
  const cwd = mkdtempSync(path.join(tmpdir(), 'playwright-typed-'));
  const files = {
    'e2e/bad.spec.ts': `${PAGE}export async function go() {\n  page.goto('/');\n}\n`,
    'e2e/good.spec.ts': `${PAGE}export async function go() {\n  await page.goto('/');\n}\n`,
    'tests/visual/bad.spec.ts': `${PAGE}export async function go() {\n  page.goto('/');\n}\n`,
    'playwright.config.ts': `${PAGE}export async function go() {\n  page.goto('/');\n}\n`,
    'scripts/gif-setup.ts': `${PAGE}export async function go() {\n  page.goto('/');\n}\n`,
    'scripts/gif-scenarios/bad.ts': `${PAGE}export async function go() {\n  page.goto('/');\n}\n`,
  };
  writeFileSync(
    path.join(cwd, 'tsconfig.json'),
    JSON.stringify({ include: ['e2e', 'tests', 'scripts', 'playwright.config.ts'] }),
  );
  for (const [file, text] of Object.entries(files)) {
    mkdirSync(path.join(cwd, path.dirname(file)), { recursive: true });
    writeFileSync(path.join(cwd, file), text);
  }
  const eslint = new ESLint({
    cwd,
    overrideConfigFile: true,
    baseConfig: [tseslint.configs.base, playwrightTyped],
  });
  for (const result of await eslint.lintFiles(Object.keys(files))) {
    flagged.set(
      path.relative(cwd, result.filePath),
      result.messages.map((message) => message.line),
    );
  }
}, 60_000);

describe('playwright-typed', () => {
  it.each([
    'e2e/bad.spec.ts',
    'tests/visual/bad.spec.ts',
    'playwright.config.ts',
    'scripts/gif-setup.ts',
    'scripts/gif-scenarios/bad.ts',
  ])('flags a Playwright call with no await in %s', (file) => {
    expect(flagged.get(file)).toEqual([3]);
  });

  it('passes an awaited one', () => {
    expect(flagged.get('e2e/good.spec.ts')).toEqual([]);
  });
});
