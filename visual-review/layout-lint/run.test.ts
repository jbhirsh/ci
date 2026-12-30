import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import type { capture } from './capture.ts';
import { readGate } from './gate.ts';
import { localFile, readManifest, runStates } from './run.ts';
import type { Json } from '../../lib/test-json.ts';

const box = { x: 0, y: 0, w: 100, h: 30 };
const item = (id: string) => ({ id, label: id, kind: 'text', key: id, box });
const grab = (build: string[], mock: string[]) =>
  ((url: string) =>
    Promise.resolve({
      screen: { width: 402, height: 300, items: (url.endsWith('/mock') ? mock : build).map(item) },
      png: Buffer.from(url),
    })) as unknown as typeof capture;
const manifest = (states: unknown[]) => {
  const dir = mkdtempSync(path.join(tmpdir(), 'run-'));
  const file = path.join(dir, 'states.json');
  writeFileSync(file, JSON.stringify({ out: 'results', states }));
  return file;
};

describe('readManifest: the feature regions', () => {
  it('takes a list of css selectors and refuses anything else', () => {
    const ok = readManifest(
      manifest([{ name: 'a', url: 'b', mock: 'm', main: 'k', feature: ['.bar', '[role=dialog]'] }]),
    );
    expect(ok.states[0].feature).toEqual(['.bar', '[role=dialog]']);
    for (const feature of ['.bar', [''], [3]])
      expect(() => readManifest(manifest([{ name: 'a', url: 'b', mock: 'm', main: 'k', feature }]))).toThrow(
        '"feature" is a list of css selectors',
      );
  });
});

describe('readManifest', () => {
  it('resolves out beside the file and refuses a state with no mock and no reason', () => {
    const ok = readManifest(manifest([{ name: 'a', url: 'b', mock: 'm', main: 'k' }]));
    expect(ok.out.endsWith('/results')).toBe(true);
    expect(() => readManifest(manifest([{ name: 'a', url: 'b' }]))).toThrow('notChecked');
    expect(() => readManifest(manifest([{ name: 'a', url: 'b', mock: 'm' }]))).toThrow('has a mock and no "main"');
    expect(() => readManifest(manifest([]))).toThrow('not a states file');
    expect(() => readManifest(manifest([{ name: 'a' }]))).toThrow('"name" and a "url"');
    const twice = [
      { name: 'a', url: 'b', mock: 'm', main: 'k' },
      { name: 'a', url: 'b', mock: 'm', main: 'k' },
    ];
    expect(() => readManifest(manifest(twice))).toThrow('twice');
  });
});

describe('localFile', () => {
  it('names a file, not a server', () => {
    expect(localFile('http://x/y')).toBeUndefined();
    expect(localFile(undefined)).toBeUndefined();
    expect(localFile('file:///a/b.html')).toBe('/a/b.html');
    expect(localFile('m.html')?.endsWith('/m.html')).toBe(true);
  });
});

describe('runStates', () => {
  it('runs every pass, stamps the states and records a reason for an unchecked mock', async () => {
    const m = readManifest(
      manifest([
        { name: 'a', url: 'build', mock: 'mock', main: 'main' },
        { name: 'b', url: 'build', notChecked: 'no source saved' },
      ]),
    );
    vi.spyOn(console, 'log').mockImplementation(() => {});
    expect(await runStates(m, [], grab(['x'], ['x']))).toBe(0);
    const g = readGate(m.out);
    expect(Object.keys(g?.stamps ?? {})).toEqual(['a', 'b']);
    expect(g?.notChecked).toEqual({ b: 'no source saved' });
    expect((JSON.parse(readFileSync(path.join(m.out, 'a-lint.json'), 'utf8')) as Json).drift).toBe(true);
  });

  it('counts an item missing from the build as a failure, and --only runs one state', async () => {
    const m = readManifest(manifest([{ name: 'a', url: 'build', mock: 'mock', main: 'main' }]));
    vi.spyOn(console, 'log').mockImplementation(() => {});
    expect(await runStates(m, ['a'], grab(['x'], ['x', 'y']))).toBe(1);
    await expect(runStates(m, ['zz'], grab(['x'], ['x']))).rejects.toThrow('no such state');
  });
});

describe('runStates: the mock is held to main outside the feature', () => {
  const at = (id: string, y: number) => ({ ...item(id), box: { x: 0, y, w: 100, h: 30 } });
  const features = [{ name: 'f', box: { x: 0, y: 200, w: 402, h: 80 } }];
  const grabMain = (titleSize: number) =>
    ((url: string) => {
      const mock = url.endsWith('/mock');
      const title = {
        ...at('Title', 10),
        font: { size: mock ? titleSize : 14, weight: 400, family: 'SF' },
      };
      const items = [title, at('Menu', 220)];
      return Promise.resolve({
        screen: {
          width: 402,
          height: 300,
          items,
          features: mock || url.endsWith('/build') ? features : undefined,
        },
        png: Buffer.from(url),
      });
    }) as unknown as typeof capture;
  const run = async (titleSize: number) => {
    const m = readManifest(manifest([{ name: 'a', url: 'build', mock: 'mock', main: 'main', feature: ['.menu'] }]));
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    try {
      return await runStates(m, [], grabMain(titleSize));
    } finally {
      log.mockRestore();
    }
  };
  it('passes a mock that is main outside the feature', async () => {
    expect(await run(14)).toBe(0);
  });
  it('fails a mock that changed a piece outside the feature', async () => {
    expect(await run(18)).toBe(1);
  });
});
