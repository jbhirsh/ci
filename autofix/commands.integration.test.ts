import { describe, expect, it } from 'vitest';
import { testApp } from '../review/testApp.ts';
import { appFacts } from './commands.ts';

describe('appFacts', () => {
  it("reads the app's scripts, its lockfile's bins and its make targets", () => {
    const root = testApp({
      'package.json': JSON.stringify({ scripts: { lint: 'eslint .' } }),
      'package-lock.json': JSON.stringify({
        packages: {
          '': {},
          'node_modules/@playwright/test': { bin: { playwright: 'cli.js' } },
          'node_modules/tsx': { bin: 'dist/cli.mjs' },
        },
      }),
      Makefile: 'check: lint\n\tnpm run check\nX := 1\n',
    });
    const read = appFacts(root);
    expect([...read.scripts]).toEqual(['lint']);
    expect([...read.bins].sort()).toEqual(['playwright', 'tsx']);
    expect([...read.makeTargets]).toEqual(['check']);
    expect(read.read('Makefile')).toContain('check:');
    expect(read.read('missing')).toBeNull();
  });
  it('falls back to node_modules/.bin, and to nothing', () => {
    const root = testApp({ 'node_modules/.bin/eslint': '' });
    expect([...appFacts(root).bins]).toEqual(['eslint']);
    expect([...appFacts(testApp({})).bins]).toEqual([]);
  });
});
