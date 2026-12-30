// What the tests read a built report with: its data, and the page run in jsdom.

import { createRequire } from 'node:module';
import { gunzipSync } from 'node:zlib';
import type { Model } from './model.ts';

type Win = typeof globalThis;
type Dom = { window: Win };
type Console = { on: (event: 'jsdomError', then: (error: Error) => void) => Console };
/** jsdom, which ships no types: the part of it these tests use. */
const { JSDOM, VirtualConsole } = createRequire(import.meta.url)('jsdom') as {
  JSDOM: new (html: string, options?: object) => Dom;
  VirtualConsole: new () => Console;
};
// jsdom sets itself up in its first window. Made here, no one test waits for it.
new JSDOM('');

/**
 * The model a built report carries, its tests back in rows.
 */
export function modelOf(page: string | null): Model {
  const packed = /return model;\n\}\)\('([A-Za-z0-9+/=]+)'\)/.exec(page ?? '')?.[1];
  if (!packed) throw new Error('the page has no packed data');
  const model = JSON.parse(gunzipSync(Buffer.from(packed, 'base64')).toString()) as Model;
  const columns = model.tests as unknown as Record<string, unknown[]> | unknown[] | null;
  if (columns && !Array.isArray(columns))
    model.tests = columns.title.map((_, i) =>
      Object.fromEntries(Object.entries(columns).map(([k, column]) => [k, column[i]])),
    ) as Model['tests'];
  return model;
}

/** The window's globals the page's script reads by their bare names. */
const GLOBALS = [
  'window',
  'document',
  'addEventListener',
  'matchMedia',
  'innerWidth',
  'innerHeight',
  'requestAnimationFrame',
  'cancelAnimationFrame',
] as const;
type Script = (...values: unknown[]) => Promise<void>;
const AsyncFunction = (Object.getPrototypeOf(async () => {}) as { constructor: new (...text: string[]) => Script })
  .constructor;
/** Each page's script, compiled once: its data is taken out, so pages that differ in data alone share one. */
const compiled = new Map<string, Script>();

/**
 * The page run in jsdom, its script finished. The script runs in this process with the window's
 * GLOBALS. An error in a handler is thrown to whoever sent the event. The HTML has no script or
 * styles, which parse slowly.
 */
export async function runPage(page: string, beforeParse: (window: Win) => void): Promise<Win> {
  let script = '';
  let packed = '';
  const html = page
    .replace(/<style>[\s\S]*?<\/style>/g, '')
    .replace(/<script type="module">([\s\S]*?)<\/script>/, (_, body: string) => ((script = body), ''));
  script = script.replace(/\}\)\('([A-Za-z0-9+/=]+)'\)/, (_, data: string) => ((packed = data), '})(packed)'));
  const virtualConsole = new VirtualConsole().on('jsdomError', (error) => {
    throw error;
  });
  const { window } = new JSDOM(html, { beforeParse, virtualConsole, pretendToBeVisual: true });
  const run = compiled.get(script) ?? new AsyncFunction(...GLOBALS, 'packed', script);
  compiled.set(script, run);
  const values = GLOBALS.map((name) => {
    const value: unknown = window[name];
    return typeof value === 'function' ? (value.bind(window) as unknown) : value;
  });
  await run(...values, packed);
  return window;
}
