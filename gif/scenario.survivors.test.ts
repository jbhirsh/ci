import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { isScenarioFile, loadModule, scenarioProblems } from './scenario.ts';

const play = () => {};

describe('loadModule, a Vite with no runnerImport', () => {
  it("imports with Node's import", async () => {
    const root = mkdtempSync(path.join(tmpdir(), 'gif-scenario-'));
    writeFileSync(path.join(root, 'package.json'), '{"type": "module"}');
    writeFileSync(path.join(root, 'flow.mjs'), 'export default { play: async () => {} };');
    mkdirSync(path.join(root, 'node_modules', 'vite'), { recursive: true });
    writeFileSync(
      path.join(root, 'node_modules', 'vite', 'package.json'),
      '{"name": "vite", "type": "module", "exports": "./index.js"}',
    );
    writeFileSync(path.join(root, 'node_modules', 'vite', 'index.js'), 'export const version = 1;');
    const module = await loadModule('flow.mjs', root);
    expect(typeof (module.default as { play?: unknown }).play).toBe('function');
  });
});

describe('scenarioProblems, one field at a time', () => {
  const problems = (fields: Record<string, unknown>) => scenarioProblems({ play, ...fields });
  const VIEWPORT = 'viewport must be { width, height }';
  const CLIP = 'clip must be { x, y, width, height } or a function of the page';

  it('takes a viewport only as an object of two numbers above 0', () => {
    expect(problems({ viewport: { width: 10, height: 20 } })).toEqual([]);
    for (const viewport of [
      null,
      5,
      [],
      { width: 10 },
      { height: 10 },
      { width: 0, height: 10 },
      { width: 10, height: 0 },
      { width: 10, height: -1 },
      { width: '10', height: 10 },
      { width: 10, height: '10' },
      Object.assign(() => {}, { width: 10, height: 10 }),
    ]) {
      expect(problems({ viewport }), JSON.stringify(viewport)).toEqual([VIEWPORT]);
    }
  });

  it('takes a clip as a function, or as a box of four numbers', () => {
    expect(problems({ clip: play })).toEqual([]);
    expect(problems({ clip: { x: 0, y: 0, width: 10, height: 10 } })).toEqual([]);
    for (const clip of [
      null,
      { x: 1, width: 10, height: 10 },
      { y: 1, width: 10, height: 10 },
      { x: 'a', y: 1, width: 10, height: 10 },
      { x: 1, y: 'a', width: 10, height: 10 },
      { x: 1, y: 1, width: 10 },
      { x: 1, y: 1, height: 10 },
      { x: 1, y: 1, width: 0, height: 10 },
      { x: 1, y: 1, width: 10, height: 0 },
    ]) {
      expect(problems({ clip }), JSON.stringify(clip)).toEqual([CLIP]);
    }
  });

  it('takes a name of letters, digits, dots, underscores and dashes', () => {
    expect(problems({ name: 'a.b_c-1' })).toEqual([]);
    for (const name of [5, null, '', 'a b']) {
      expect(problems({ name }), String(name)).toEqual(['name must be letters, digits, . _ -']);
    }
  });

  it('takes a path that starts with a slash', () => {
    expect(problems({ path: '/a' })).toEqual([]);
    for (const at of [5, null, 'a', '']) {
      expect(problems({ path: at }), String(at)).toEqual(["path must start with '/'"]);
    }
  });

  it('takes light and dark', () => {
    expect(problems({ colorScheme: 'light' })).toEqual([]);
    expect(problems({ colorScheme: 'dark' })).toEqual([]);
    expect(problems({ colorScheme: 'Light' })).toEqual(["colorScheme must be 'light' or 'dark'"]);
  });

  it('takes a width that is a number above 0', () => {
    expect(problems({ width: 1 })).toEqual([]);
    for (const width of [0, '5', null, NaN]) {
      expect(problems({ width }), String(width)).toEqual(['width must be a number above 0']);
    }
  });
});

describe('isScenarioFile, whole names', () => {
  it('takes a Maestro flow only when the name ends .yaml', () => {
    expect(isScenarioFile('a.yaml', 'ci-videos')).toBe(true);
    expect(isScenarioFile('a.yaml.bak', 'ci-videos')).toBe(false);
    expect(isScenarioFile('dir/a.yaml', 'ci-videos')).toBe(false);
  });
  it('takes a module only when the name ends in its extension, and is no test or declaration', () => {
    expect(isScenarioFile('a.ts.bak')).toBe(false);
    expect(isScenarioFile('a.js.map')).toBe(false);
    expect(isScenarioFile('a.test.ts')).toBe(false);
    expect(isScenarioFile('a.d.js')).toBe(false);
    expect(isScenarioFile('a.test.ts.js')).toBe(true);
    expect(isScenarioFile('a.d.mjs.ts')).toBe(true);
  });
});
