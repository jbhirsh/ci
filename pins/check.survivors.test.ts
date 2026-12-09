import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { importOnly } from '../lib/test-script.ts';
import {
  dependabotFindings,
  expoManaged,
  ignoreFilesArgs,
  isPinnedRange,
  yamlFiles,
  yamlFindings,
} from './check.ts';

afterEach(() => {
  vi.doUnmock('node:fs');
  vi.resetModules();
});

describe('an upper bound at a major', () => {
  it('holds a bound whose last number has more than one digit or zero', () => {
    expect(isPinnedRange('<2.0.00')).toBe(true);
    expect(isPinnedRange('<2.00')).toBe(true);
    expect(isPinnedRange('<2.0.10')).toBe(true);
    expect(isPinnedRange('<2.0.0')).toBe(false);
  });
});

describe('expoManaged', () => {
  const app = (exclude: unknown) => {
    const root = mkdtempSync(path.join(tmpdir(), 'pins-expo-'));
    mkdirSync(path.join(root, 'node_modules', 'expo'), { recursive: true });
    writeFileSync(
      path.join(root, 'node_modules', 'expo', 'bundledNativeModules.json'),
      '{"a":"1"}',
    );
    return expoManaged(root, { dependencies: { expo: '^1.0.0' }, expo: { install: { exclude } } });
  };
  it('drops each excluded package, and reads nothing out of a string', () => {
    expect([...app(['a'])].sort()).toEqual(['@types/react', 'expo']);
    expect([...app('a')].sort()).toEqual(['@types/react', 'a', 'expo']);
    expect([...app({ length: 1, 0: 'a' })].sort()).toEqual(['@types/react', 'a', 'expo']);
  });
});

describe('ignoreFilesArgs', () => {
  it('reads each command of a script apart, with a glob after a script starting with an operator', () => {
    expect(ignoreFilesArgs('&& type-coverage --ignore-files a')).toEqual(['a']);
    expect(ignoreFilesArgs('a || type-coverage --ignore-files b ; c --ignore-files d')).toEqual([
      'b',
    ]);
    expect(ignoreFilesArgs('x --ignore-files a & type-coverage --ignore-files b')).toEqual(['b']);
  });
});

describe('dependabotFindings, a list that ends', () => {
  it('stops at a sibling key at its own indent, and reads a deeper list after it as no entry of ignore', () => {
    const text = [
      'updates:',
      '  - package-ecosystem: npm',
      '    ignore:',
      '    schedule:',
      '      - dependency-name: foo',
    ].join('\n');
    expect(dependabotFindings(text, 'd.yml')).toEqual([]);
  });
});

describe('yamlFindings, the step a pin is in', () => {
  it('skips a whitespace-only line of lower indent while looking for the step', () => {
    const text = [
      '# held back because the later ones broke the build',
      '  - name: s',
      '    with:',
      ' ',
      '      version: 1.2.3',
    ].join('\n');
    expect(yamlFindings(text, 'a.yml')).toEqual([]);
  });

  it('takes a reason right after # with no space, and a pin line cut at the comment', () => {
    expect(
      yamlFindings('  - uses: a/b@v1.2 #pinned because of a broken release\n', 'a.yml'),
    ).toEqual([]);
    expect(yamlFindings('  - uses: a/b@v1.2 # v1.2.3\n', 'a.yml')).toHaveLength(1);
  });
});

describe('yamlFiles', () => {
  it('sorts what it finds, whatever order the folder lists', async () => {
    const root = mkdtempSync(path.join(tmpdir(), 'pins-files-'));
    for (const rel of ['action.yml', 'a/action.yml', 'b/action.yml', 'c/d/action.yml']) {
      mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
      writeFileSync(path.join(root, rel), '');
    }
    vi.doMock('node:fs', async (original) => {
      const real = await original<typeof import('node:fs')>();
      return {
        ...real,
        readdirSync: (dir: string, options: object) =>
          [
            ...(real.readdirSync as (d: string, o: object) => { name: string }[])(dir, options),
          ].reverse(),
      };
    });
    vi.resetModules();
    const fresh = await import('./check.ts');
    expect(fresh.yamlFiles(root)).toEqual([
      'a/action.yml',
      'action.yml',
      'b/action.yml',
      'c/d/action.yml',
    ]);
    expect(yamlFiles(root)).toEqual(fresh.yamlFiles(root));
  });
});

describe('as a module', () => {
  it('runs nothing when imported', async () => {
    expect(await importOnly(new URL('./check.ts', import.meta.url).pathname)).toBeUndefined();
  });
});
