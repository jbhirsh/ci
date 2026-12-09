import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { stepOutputs } from '../lib/test-script.ts';
import { defaults, main, parseSettings } from './settings.ts';

afterEach(() => {
  delete process.env.GITHUB_OUTPUT;
});

function app(ci: unknown) {
  const root = mkdtempSync(path.join(tmpdir(), 'settings-'));
  mkdirSync(path.join(root, '.github'));
  writeFileSync(path.join(root, '.github', 'ci.json'), JSON.stringify(ci));
  writeFileSync(path.join(root, 'stryker.config.json'), '{"mutate":["src/**/*.ts"]}');
  return root;
}

describe('main, every output', () => {
  it('writes each setting an action reads, by default', () => {
    const out = stepOutputs();
    process.env.GITHUB_OUTPUT = out.file;
    expect(main(app({}))).toBe(0);
    expect(out.read()).toEqual({
      'stryker-config': 'stryker.config.json',
      'node-options': '',
      install: 'npm ci',
      browsers: '',
      'per-file-threshold': '',
      'cache-prefix': 'stryker-incremental',
      'restore-main': 'true',
      'push-timeout-minutes': '170',
      'sweep-shards': '8',
      'sweep-timeout-minutes': '180',
    });
  });
  it('writes the settings an app changed', () => {
    const out = stepOutputs();
    process.env.GITHUB_OUTPUT = out.file;
    const root = app({
      mutation: {
        strykerConfig: 'stryker.config.json',
        install: 'npm i',
        cache: { restoreMain: false },
        push: { timeoutMinutes: 30 },
        sweep: { shards: 3, timeoutMinutes: 45 },
      },
    });
    expect(main(root)).toBe(0);
    expect(out.read()).toMatchObject({
      install: 'npm i',
      'restore-main': 'false',
      'push-timeout-minutes': '30',
      'sweep-shards': '3',
      'sweep-timeout-minutes': '45',
    });
  });
});

describe('defaults', () => {
  it('has the push job time out at 170 minutes', () => {
    expect(defaults().push).toEqual({ timeoutMinutes: 170 });
  });
});

describe('parseSettings, the per-file threshold', () => {
  const given = (value: unknown) => parseSettings({ perFileThreshold: value });
  it('takes a score from 0 to 100 inclusive, or null', () => {
    expect(given(0).perFileThreshold).toBe(0);
    expect(given(100).perFileThreshold).toBe(100);
    expect(given(99.5).perFileThreshold).toBe(99.5);
    expect(given(null).perFileThreshold).toBeNull();
  });
  it('refuses anything else', () => {
    for (const value of [-1, 101, '80', true, [], {}]) {
      expect(() => given(value), JSON.stringify(value)).toThrow(/must be a score from 0 to 100/);
    }
  });
});
