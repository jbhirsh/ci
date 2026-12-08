import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { appConfig, lockedVersion } from './app.ts';

describe('appConfig, on its edges', () => {
  it('refuses a tool whose key is null', () => {
    const root = mkdtempSync(path.join(tmpdir(), 'app-config-'));
    mkdirSync(path.join(root, '.github'));
    writeFileSync(path.join(root, '.github', 'ci.json'), '{"mutation": null}');
    expect(() => appConfig('mutation', root)).toThrow('"mutation" must be an object');
  });
});

describe('lockedVersion, on its edges', () => {
  it('says a lockfile with a null package map pins nothing', () => {
    expect(() => lockedVersion({ packages: null }, 'x')).toThrow('pins no version of x');
  });
  it('takes only a string for a release', () => {
    const lock = (version: unknown) => ({ packages: { 'node_modules/x': { version } } });
    expect(() => lockedVersion(lock(['1.2.3']), 'x')).toThrow('must be a release');
    expect(() => lockedVersion(lock(1), 'x')).toThrow('must be a release');
    expect(lockedVersion(lock('1.2.3'), 'x')).toBe('1.2.3');
  });
});
