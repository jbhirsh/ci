// @vitest-environment node
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { cli } from './check.ts';
import { onlyComments, typescriptFor } from './git.ts';
import { importOnly, runAsScript } from '../lib/test-script.ts';

// Loads TypeScript, so no one test waits for it.
typescriptFor();

describe('the changes between two commits', () => {
  it('asks for a base', () => {
    const said: string[] = [];
    expect(cli([], '.', (line) => said.push(line))).toBe(2);
    expect(said).toEqual(['Usage: check.ts <base> [head]']);
  });
});

describe('the TypeScript used', () => {
  /** An app whose own `typescript` is `source`. */
  const app = (source: string) => {
    const root = mkdtempSync(path.join(tmpdir(), 'comment-only-ts-'));
    const dir = path.join(root, 'node_modules', 'typescript');
    mkdirSync(dir, { recursive: true });
    writeFileSync(path.join(dir, 'package.json'), '{"main":"index.js"}');
    writeFileSync(path.join(dir, 'index.js'), source);
    return root;
  };

  it('is the app’s, when it can parse', () => {
    expect(typescriptFor(app('exports.createSourceFile = () => 0; exports.mine = true;'))).toMatchObject({
      mine: true,
    });
  });

  it('is this repo’s for an app’s that cannot, and with no app', () => {
    expect(typescriptFor(app('exports.mine = true;'))).toHaveProperty('createSourceFile');
    expect(typescriptFor(app('exports.mine = true;'))).not.toHaveProperty('mine');
    expect(typescriptFor()).toHaveProperty('createSourceFile');
  });

  it('counts a file git cannot show as changed', () => {
    const git = () => {
      throw new Error('no such file');
    };
    expect(onlyComments(git, typescriptFor(), 'a', 'b', 'a.ts')).toBe(false);
  });
});

describe('node comment-only/check.ts', () => {
  const file = path.resolve(import.meta.dirname, 'check.ts');

  it('runs nothing when it is only imported', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    expect(await importOnly(file)).toBeUndefined();
    expect(log).not.toHaveBeenCalled();
    log.mockRestore();
  });

  it('gives the arguments after the script', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    expect(await runAsScript(file, [], {})).toBe(2);
    expect(log.mock.calls).toEqual([['Usage: check.ts <base> [head]']]);
    log.mockRestore();
  });
});
