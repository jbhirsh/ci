import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { cli, selftest } from './selftest.ts';

function app(script: string) {
  const root = mkdtempSync(path.join(tmpdir(), 'waits-self-'));
  execFileSync('git', ['init', '-q', root]);
  writeFileSync(path.join(root, 'a.sh'), script);
  execFileSync('git', ['-C', root, 'add', 'a.sh']);
  return root;
}

describe('selftest', () => {
  it('fails an app that waits, and only reports a paused one', () => {
    const root = app('sleep 1\n');
    expect(selftest(root, 'BoardGames')).toMatchObject({
      passed: false,
      lines: ['waits: 1 fixed wait(s).', expect.stringContaining('a.sh:1: sleep')],
    });
    expect(selftest(root, 'sift').passed).toBe(true);
    expect(selftest(root, undefined).passed).toBe(false);
  });
});

describe('cli', () => {
  it('exits by the result', () => {
    expect(cli([app('true\n')], 'BoardGames', () => {})).toBe(0);
    expect(cli([app('sleep 1\n')], 'BoardGames', () => {})).toBe(1);
  });
  it("fails when the checkout can't be read", () => {
    const out: string[] = [];
    expect(cli([path.join(tmpdir(), 'no-such-app')], 'sift', (l) => out.push(l))).toBe(1);
    expect(out[0]).toContain('waits self-test failed');
  });
});
