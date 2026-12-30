import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { capture as grab } from './capture.ts';
import type { Browser, capture } from './capture.ts';
import { inventoryKey } from './inventory.ts';
import { readManifest } from './run.ts';
import { lintState } from './state.ts';

/** The scheme a capture asked for, by each page it opened: the capture throws once asked, so nothing is measured. */
async function schemesAsked(scheme?: 'light') {
  const seen: unknown[] = [];
  const stopping = ((_url: string, _steps: unknown, options: { scheme?: string } = {}) => {
    seen.push(options.scheme ?? 'dark');
    return Promise.reject(new Error('stop'));
  }) as unknown as typeof capture;
  await expect(
    lintState(
      {
        name: 's',
        out: mkdtempSync(path.join(tmpdir(), 'light-')),
        url: 'http://b/',
        mock: 'http://m/',
        main: 'http://k/',
        scheme,
      },
      stopping,
    ),
  ).rejects.toThrow('stop');
  return seen;
}

describe('a state in the light theme', () => {
  it('opens the build, the mock and main light, and a state with none dark', async () => {
    expect(await schemesAsked('light')).toEqual(['light', 'light', 'light']);
    expect(await schemesAsked()).toEqual(['dark', 'dark', 'dark']);
  });

  it('opens the browser page with the scheme the state names', async () => {
    const asked: string[] = [];
    const browser: Browser = {
      close: () => Promise.resolve(undefined),
      newPage: (o) => {
        asked.push(o.colorScheme);
        return Promise.reject(new Error('stop'));
      },
    };
    await expect(
      grab('http://x/', [], { width: 40, height: 40, open: () => Promise.resolve(browser) }),
    ).rejects.toThrow('stop');
    await expect(
      grab('http://x/', [], {
        width: 40,
        height: 40,
        open: () => Promise.resolve(browser),
        band: false,
        keep: false,
        scheme: 'light',
      }),
    ).rejects.toThrow('stop');
    expect(asked).toEqual(['dark', 'light']);
  });

  it('reads a light state under a key of its own, and a dark one under the old key', () => {
    const dark = inventoryKey('a', [], 402, 874);
    expect(inventoryKey('a', [], 402, 874, { lenient: false, scheme: 'dark' })).toBe(dark);
    expect(inventoryKey('a', [], 402, 874, { lenient: false, scheme: 'light' })).not.toBe(dark);
    expect(JSON.parse(dark)).toHaveLength(5);
    expect(JSON.parse(inventoryKey('a', [], 402, 874, { lenient: false, scheme: 'light' }))).toEqual([
      'a',
      [],
      402,
      874,
      false,
      'light',
    ]);
  });

  it('takes dark or light in a manifest and refuses anything else', () => {
    const file = (scheme?: string) => {
      const f = path.join(mkdtempSync(path.join(tmpdir(), 'light-')), 'states.json');
      writeFileSync(
        f,
        JSON.stringify({
          out: 'o',
          states: [{ name: 'a', url: 'b', mock: 'm', main: 'k', scheme }],
        }),
      );
      return f;
    };
    for (const scheme of ['dark', 'light', undefined]) expect(readManifest(file(scheme)).states[0].scheme).toBe(scheme);
    expect(() => readManifest(file('sepia'))).toThrow('"scheme" is "dark" or "light"');
  });
});
