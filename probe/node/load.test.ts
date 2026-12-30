import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { describe, expect, it, vi } from 'vitest';
import { byteSizes, loadHooks, loadOnce, microseconds } from './load.ts';
import type { HookEvent } from './imports.ts';

describe('loadHooks', () => {
  it('logs when each resolve and load began, with its URL, and passes on what it got', () => {
    const events: HookEvent[] = [];
    let now = 0;
    const hooks = loadHooks(events, () => (now += 10));
    const resolved = { url: 'file:///app/a.js', format: 'module' as const };
    const loaded = { format: 'module' as const, source: 'export {}' };
    const context = { conditions: [], importAttributes: {}, parentURL: undefined };
    expect(hooks.resolve('./a.js', context, () => resolved)).toBe(resolved);
    expect(hooks.load('file:///app/a.js', { ...context, format: undefined }, () => loaded)).toBe(loaded);
    expect(events).toEqual([
      { t: 10, kind: 'resolve', url: 'file:///app/a.js' },
      { t: 20, kind: 'load', url: 'file:///app/a.js' },
    ]);
  });

  it('reads the clock before passing on, so a hook marks when its work began', () => {
    const events: HookEvent[] = [];
    let now = 0;
    const hooks = loadHooks(events, () => now);
    hooks.resolve('x', { conditions: [], importAttributes: {}, parentURL: undefined }, () => {
      now = 99;
      return { url: 'node:fs' };
    });
    expect(events[0].t).toBe(0);
  });
});

describe('microseconds', () => {
  it('is process.hrtime in µs, the profile’s clock, and never goes back', () => {
    const before = Number(process.hrtime.bigint() / 1000n);
    const a = microseconds();
    const after = Number(process.hrtime.bigint() / 1000n);
    expect(a).toBeGreaterThanOrEqual(before - 1);
    expect(a).toBeLessThanOrEqual(after + 1);
    expect(microseconds()).toBeGreaterThanOrEqual(a);
  });
});

describe('byteSizes', () => {
  it("gives each loaded file's size once, leaving out what isn't a file there", () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'probe-node-load-'));
    const file = path.join(dir, 'a.js');
    writeFileSync(file, 'export const a = 1;\n');
    const url = pathToFileURL(file).href;
    expect(
      byteSizes([
        { t: 0, kind: 'resolve', url },
        { t: 0, kind: 'resolve', url: pathToFileURL(path.join(dir, 'missing.js')).href },
        { t: 1, kind: 'load', url },
        { t: 2, kind: 'load', url },
        { t: 3, kind: 'load', url: 'node:fs' },
      ]),
    ).toEqual({ [url]: 20 });
  });
});

describe('loadOnce', () => {
  it('imports the entry between its marks, writes the log, and exits 0', async () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'probe-node-once-'));
    const entry = path.join(dir, 'entry.mjs');
    writeFileSync(entry, 'export default () => {};\n');
    const logFile = path.join(dir, 'log.json');
    const register = vi.fn();
    const exit = vi.fn();
    await loadOnce(pathToFileURL(entry).href, logFile, { register, exit });
    expect(register).toHaveBeenCalledWith({
      resolve: expect.any(Function) as unknown,
      load: expect.any(Function) as unknown,
    });
    expect(exit).toHaveBeenCalledWith(0);
    const log = JSON.parse(readFileSync(logFile, 'utf8')) as { after: number; before: number };
    expect(log.after).toBeGreaterThanOrEqual(log.before);
    expect(log).toMatchObject({ events: [], bytes: {} });
  });

  it('exits 1, writing no log, when the entry throws as it loads', async () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'probe-node-once-'));
    const entry = path.join(dir, 'entry.mjs');
    writeFileSync(entry, "throw new Error('no database');\n");
    const exit = vi.fn();
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    await loadOnce(pathToFileURL(entry).href, path.join(dir, 'log.json'), {
      register: () => {},
      exit,
    });
    expect(exit).toHaveBeenCalledWith(1);
    expect(error).toHaveBeenCalled();
    expect(() => readFileSync(path.join(dir, 'log.json'))).toThrow();
    error.mockRestore();
  });
});
