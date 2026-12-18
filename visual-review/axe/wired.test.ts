import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { code, motionWired, shooters, visualSpecs, wired } from './wired.ts';

/** An app checkout with these files (path to text). */
function app(files: Record<string, string>): string {
  const root = mkdtempSync(path.join(tmpdir(), 'axe-self-'));
  for (const [rel, text] of Object.entries(files)) {
    mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
    writeFileSync(path.join(root, rel), text);
  }
  return root;
}
const SHOOTS = "await expect(page).toHaveScreenshot('a.png');\n";

describe('visualSpecs', () => {
  it('lists a spec that shoots itself', () => {
    expect(visualSpecs(app({ 'e2e/a.spec.ts': SHOOTS, 'e2e/b.spec.ts': 'test()' }))).toEqual([
      'e2e/a.spec.ts',
    ]);
  });
  it('follows a relative import to a helper that shoots', () => {
    const root = app({
      'e2e/v.spec.ts': "import { shoot } from './visual';\nawait shoot(page, 'a');\n",
      'e2e/visual.ts': `export async function shoot(page, name) {\n  await expect(page).toHaveScreenshot(name);\n}\n`,
      'e2e/other.spec.ts': "import { x } from './util';\nx();\n",
      'e2e/util.ts': 'export const x = () => 1;\n',
    });
    expect(visualSpecs(root)).toEqual(['e2e/v.spec.ts']);
  });
  it('finds a helper written as a const, and a folder index', () => {
    const root = app({
      'tests/a.spec.ts': "import { snap } from './lib';\nawait snap();\n",
      'tests/lib/index.ts': `export const snap = async () => {\n  await expect(p).toHaveScreenshot('x');\n};\n`,
    });
    expect(visualSpecs(root)).toEqual(['tests/a.spec.ts']);
  });
  it('does not count a spec that imports a shooter but only calls a helper that waits', () => {
    const root = app({
      'e2e/p.spec.ts': "import { settle } from './visual';\nawait settle(page);\n",
      'e2e/visual.ts': `export async function settle(page) {\n  await page.waitForTimeout(0);\n}\n\nexport async function shoot(page) {\n  await expect(page).toHaveScreenshot('a');\n}\n`,
    });
    expect(visualSpecs(root)).toEqual([]);
  });
  it('ignores a package import and an import of a file that is not there', () => {
    expect(
      visualSpecs(
        app({
          'e2e/a.spec.ts':
            "import { test } from '@playwright/test';\nimport { y } from './gone';\ny();\n",
        }),
      ),
    ).toEqual([]);
  });
  it('skips dependencies, build output and dot folders', () => {
    const root = app({
      'node_modules/p/a.spec.ts': SHOOTS,
      'dist/a.spec.ts': SHOOTS,
      '.github/a.spec.ts': SHOOTS,
    });
    expect(visualSpecs(root)).toEqual([]);
  });
});

describe('shooters', () => {
  it('lists the functions and consts that shoot, exported or not, async or not', () => {
    const text = [
      'function plain() {\n  expect(p).toHaveScreenshot();\n}',
      'export async function loud() {\n  expect(p).toHaveScreenshot();\n}',
      'const arrow = () => {\n  expect(p).toHaveScreenshot();\n};',
      'function waits() {\n  const inner = 1;\n  expect(p).toHaveScreenshot();\n}',
      'function quiet() {\n  return 1;\n}',
      'const last = () => expect(p).toHaveScreenshot();',
    ].join('\n');
    expect(shooters(text)).toEqual(['plain', 'loud', 'arrow', 'waits', 'last']);
  });
});

describe('code', () => {
  it('drops a whole-line comment, indented or not, and a block comment', () => {
    expect(code('a\n  // b toHaveScreenshot(\n// c\n/* d */e')).toBe('a\n\n\ne');
  });
  it('keeps a slash pair inside a line of code', () => {
    expect(code("goto('http://x'); shoot();")).toBe("goto('http://x'); shoot();");
  });
});

describe('visualSpecs, on what is not a spec', () => {
  it('reads only .spec.ts files, and imports of .ts and .tsx files', () => {
    const root = app({
      'e2e/a.spec.ts.bak': SHOOTS,
      'e2e/b.spec.ts': "import { s } from './lib.ts.json';\ns();\n",
      'e2e/lib.ts.json': 'export function s() {\n  expect(p).toHaveScreenshot();\n}\n',
    });
    expect(visualSpecs(root)).toEqual([]);
  });
});

describe('wired', () => {
  it('does not count a call that only a comment names', () => {
    const root = app({
      'e2e/axe-check.ts': '',
      'e2e/a.spec.ts': `${SHOOTS}// axeAfterEach(test) goes here\n`,
    });
    expect(() => wired(root)).toThrow(/never call axeAfterEach/);
  });

  it('has nothing to scan without visual specs', () => {
    expect(wired(app({ 'e2e/a.spec.ts': 'test()' }))).toEqual([
      'axe: no visual specs; nothing to scan.',
    ]);
  });
  it('says so, and passes, while the app holds no axe-check.ts', () => {
    expect(wired(app({ 'e2e/a.spec.ts': SHOOTS }))[0]).toMatch(/no axe-check\.ts yet/);
  });
  it('passes when every visual spec calls axeAfterEach', () => {
    const root = app({ 'e2e/axe-check.ts': '', 'e2e/a.spec.ts': `${SHOOTS}axeAfterEach(test);\n` });
    expect(wired(root)[0]).toBe('axe: 1 visual spec(s), all scanned (e2e/a.spec.ts).');
  });
  it('fails, naming the file, when axe-check.ts has no keys-check.ts beside it', () => {
    const root = app({
      'e2e/axe-check.ts': "import { keyboardProblems } from './keys-check.ts';\n",
      'tests/keys-check.ts': '',
      'e2e/a.spec.ts': `${SHOOTS}axeAfterEach(test);\n`,
    });
    expect(() => wired(root)).toThrow(/e2e\/axe-check\.ts imports keys-check\.ts, which is not/);
    // a copy from before the walk imports nothing, so an app the sync has not reached yet passes
    expect(
      wired(app({ 'e2e/axe-check.ts': '', 'e2e/a.spec.ts': `${SHOOTS}axeAfterEach(test);\n` }))[0],
    ).toMatch(/all scanned/);
    // and one that imports it with the file beside it passes
    expect(
      wired(
        app({
          'e2e/axe-check.ts': "import { keyboardProblems } from './keys-check.ts';\n",
          'e2e/keys-check.ts': '',
          'e2e/a.spec.ts': `${SHOOTS}axeAfterEach(test);\n`,
        }),
      )[0],
    ).toMatch(/all scanned/);
  });
  it('fails, naming the spec, when one is not wired', () => {
    const root = app({
      'tests/axe-check.ts': '',
      'tests/a.spec.ts': `${SHOOTS}axeAfterEach(test);\n`,
      'tests/b.spec.ts': SHOOTS,
    });
    expect(() => wired(root)).toThrow(
      /tests\/b\.spec\.ts take screenshots but never call axeAfterEach\(test\)/,
    );
  });
});

describe('motionWired', () => {
  it('has nothing to check without visual specs', () => {
    expect(motionWired(app({ 'e2e/a.spec.ts': 'test()' }))).toEqual([
      'motion: no visual specs; nothing to scan.',
    ]);
  });
  it('says so, and passes, while the app holds no motion-check.ts', () => {
    expect(motionWired(app({ 'e2e/a.spec.ts': SHOOTS }))[0]).toMatch(/no motion-check\.ts yet/);
  });
  it('passes when every visual spec calls motionAfterEach, and an axe-only app is not enough', () => {
    const root = app({
      'e2e/motion-check.ts': '',
      'e2e/a.spec.ts': `${SHOOTS}motionAfterEach(test);\n`,
    });
    expect(motionWired(root)[0]).toBe('motion: 1 visual spec(s), all checked (e2e/a.spec.ts).');
    const bare = app({
      'e2e/motion-check.ts': '',
      'e2e/a.spec.ts': `${SHOOTS}axeAfterEach(test);\n`,
    });
    expect(() => motionWired(bare)).toThrow(
      /e2e\/a\.spec\.ts take screenshots but never call motionAfterEach\(test\)/,
    );
  });
  it('does not count a call that only a comment names', () => {
    const root = app({
      'e2e/motion-check.ts': '',
      'e2e/a.spec.ts': `${SHOOTS}// motionAfterEach(test) goes here\n`,
    });
    expect(() => motionWired(root)).toThrow(/never call motionAfterEach/);
  });
});
