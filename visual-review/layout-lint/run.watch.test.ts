import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { capture } from './capture.ts';
import { readManifest, watchStates } from './run.ts';

const watchers = vi.hoisted(() => [] as { file: string; fire: () => Promise<void> }[]);
vi.mock('node:fs', async (orig) => ({
  ...(await orig<typeof import('node:fs')>()),
  watch: (file: string, cb: () => Promise<void>) => {
    watchers.push({ file, fire: cb });
  },
}));

const manifest = (states: unknown[]) => {
  const dir = mkdtempSync(path.join(tmpdir(), 'watch-'));
  const file = path.join(dir, 'states.json');
  writeFileSync(file, JSON.stringify({ out: 'results', states }));
  return file;
};
const screen = { width: 402, height: 300, items: [] as unknown[] };

afterEach(() => {
  watchers.length = 0;
  vi.restoreAllMocks();
});

describe('watchStates', () => {
  it('watches each local page a state names, and no server', () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const m = readManifest(
      manifest([
        { name: 'a', url: 'http://x/y', mock: 'mocks/a.html', main: 'http://x/main' },
        { name: 'b', url: 'build.html', mock: 'http://x/m', main: 'http://x/main' },
        { name: 'c', url: 'https://x/c', notChecked: 'none' },
      ]),
    );
    watchStates(m);
    expect(watchers.map((w) => path.basename(w.file))).toEqual(['a.html', 'build.html']);
    expect(log).toHaveBeenCalledWith('watching the local pages of each state: Ctrl-C to stop');
  });

  it('runs the state again when its file changes, one run at a time, and says why one failed', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const err = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const m = readManifest(
      manifest([
        { name: 'a', url: 'a.html', notChecked: 'no mock' },
        { name: 'b', url: 'http://x/b', notChecked: 'no mock' },
      ]),
    );
    const urls: string[] = [];
    let release: () => void = () => undefined;
    let broken = false;
    const grab = (async (url: string) => {
      urls.push(url);
      if (broken) throw new Error('page went away');
      await new Promise<void>((r) => (release = r));
      return { screen, png: Buffer.from('p') };
    }) as unknown as typeof capture;
    watchStates(m, grab);
    expect(watchers).toHaveLength(1);
    const first = watchers[0].fire();
    // a change while it runs does not start another
    await watchers[0].fire();
    expect(urls).toHaveLength(1);
    release();
    await first;
    expect(urls.map((u) => path.basename(u))).toEqual(['a.html']);
    // only the state whose file changed ran, and it is free again afterwards
    broken = true;
    await watchers[0].fire();
    expect(urls).toHaveLength(2);
    expect(err).toHaveBeenCalledWith('a: page went away');
    await watchers[0].fire();
    expect(urls).toHaveLength(3);
  });
});
