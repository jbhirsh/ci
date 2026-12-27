// What the tests read a built report with: its data, and the page run in jsdom.

import { createRequire } from 'node:module';
import { gunzipSync } from 'node:zlib';
import type { Model } from './model.ts';

type Win = typeof globalThis;
type Dom = { window: Win & { ran?: Promise<void> } };
/** jsdom, which ships no types: the part of it these tests use. */
const { JSDOM }: { JSDOM: new (html: string, options: object) => Dom } = createRequire(import.meta.url)('jsdom');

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
 * The page run in jsdom, its script finished. jsdom runs no module script, so
 * the report's goes in an async function, with Node's gzip reader.
 */
export async function runPage(page: string, beforeParse: (window: Win) => void): Promise<Win> {
  const classic = page.replace(
    /<script type="module">([\s\S]*?)<\/script>/,
    (_, body: string) => `<script>window.ran = (async () => {${body}})();</script>`,
  );
  const { window } = new JSDOM(classic, {
    runScripts: 'dangerously',
    beforeParse(w: Win) {
      Object.assign(w, { Blob, DecompressionStream, Response });
      beforeParse(w);
    },
  });
  await window.ran;
  return window;
}
