// What the tests read a built report with: its data, and the page run in jsdom.

import { createRequire } from 'node:module';
import { gunzipSync } from 'node:zlib';
import type { Model } from './model.ts';

type Win = typeof globalThis;
type Dom = { window: Win };
/** jsdom, which ships no types: the part of it these tests use. */
const { JSDOM }: { JSDOM: new (html: string, options?: object) => Dom } = createRequire(import.meta.url)('jsdom');
// jsdom sets itself up in its first window. Made here, no one test waits for it.
new JSDOM('', { runScripts: 'dangerously' });

/**
 * The model a built report carries, its tests back in rows.
 */
export function modelOf(page: string | null): Model {
  const packed = /return model;\n\}\)\('([A-Za-z0-9+/=]+)'\)/.exec(page ?? '')?.[1];
  if (!packed) throw new Error('the page has no packed data');
  const model = JSON.parse(gunzipSync(Buffer.from(packed, 'base64')).toString());
  const columns: Record<string, unknown[]> | unknown[] | null = model.tests;
  if (columns && !Array.isArray(columns))
    model.tests = columns.title.map((_, i) =>
      Object.fromEntries(Object.entries(columns).map(([k, column]) => [k, column[i]])),
    );
  return model;
}

/**
 * The page run in jsdom, its script finished. jsdom runs no module script, so it runs in an async
 * function. The HTML leaves out script and styles: parsing them takes longer than drawing the page.
 */
export async function runPage(page: string, beforeParse: (window: Win) => void): Promise<Win> {
  const scripts: string[] = [];
  const html = page
    .replace(/<style>[\s\S]*?<\/style>/g, '')
    .replace(/<script type="module">([\s\S]*?)<\/script>/, (_, body: string) => (scripts.push(body), ''));
  const { window } = new JSDOM(html, {
    runScripts: 'dangerously',
    beforeParse(w: Win) {
      Object.assign(w, { Blob, DecompressionStream, Response });
      beforeParse(w);
    },
  });
  await window.eval(`(async () => {${scripts.join('')}})()`);
  return window;
}
