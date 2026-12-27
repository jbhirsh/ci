// One job run's report page: report.html with model.ts's model written into its
// script, so the artifact opens alone. publish.ts puts it on Pages, where its
// style and script are shared files (split).
//
// The model is written gzipped. Written plain, 9,000 tests made a 6 MB page,
// and the Pages sites passed their 1 GB limit (ci#495). Also:
// - the tests go column by column, without their full names;
// - their times are kept to 0.1 ms.

import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { gzipSync } from 'node:zlib';
import type { Model } from './model.ts';

/** How many days of reports the Pages site keeps (publish.ts prunes older). */
export const KEEP_DAYS = 30;
/** The site's folder of the styles and scripts its reports share. */
export const ASSETS = 'assets';

// The marker the model replaces, with a script value. On a published page
// split() moves the data into the #data element.
const SLOT = /\/\* __REPORT_DATA__ \*\/ null/;

/**
 * The page's template.
 */
export function template(): string {
  return readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), 'report.html'), 'utf8');
}

// The page's half of pack(): the expression it reads its data with. It holds
// all it needs, so repack() can put it into a page made from an older template.
const UNPACK = `await (async (packed) => {
  const bytes = Uint8Array.from(atob(packed), (c) => c.charCodeAt(0));
  const unzipped = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip'));
  const model = await new Response(unzipped).json();
  const columns = model.tests;
  if (columns && !Array.isArray(columns))
    model.tests = columns.title.map((_, i) => Object.fromEntries(Object.keys(columns).map((k) => [k, columns[k][i]])));
  return model;
})`;

/**
 * A time in seconds to 0.1 ms. One under that stays above 0, which the page draws as "0s".
 */
function short(seconds: number | null) {
  return seconds ? Math.max(1, Math.round(seconds * 10_000)) / 10_000 : seconds;
}

/**
 * The model as the script expression that reads it back. Base64 can't end a script element.
 */
export function pack(model: Model): string {
  const tests = (model.tests ?? []).map((t) => {
    const row: Partial<typeof t> = { ...t, seconds: short(t.seconds) ?? 0, usual: short(t.usual) };
    row.times = t.times.map(short);
    delete row.name;
    return row;
  });
  const columns = tests.length
    ? Object.fromEntries(Object.keys(tests[0]).map((k) => [k, tests.map((t) => t[k as keyof typeof t])]))
    : model.tests;
  const packed = gzipSync(JSON.stringify({ ...model, tests: columns })).toString('base64');
  return `${UNPACK}('${packed}')`;
}

/**
 * The page, with the model in it.
 *
 * @param model
 * @param page the template
 */
export function report(model: Model, page: string = template()) {
  if (!SLOT.test(page)) throw new Error('report.html has no data slot');
  const data = pack(model);
  return page.replace(SLOT, () => data);
}

/**
 * A page published before the model was packed, packed now; null for any other
 * page. Its script becomes a module, as the data is awaited.
 */
export function repack(page: string): string | null {
  // The script up to its data, which is the whole model on one line.
  const found = /<script>((?:(?!<\/script>)[\s\S])*?)const data = (\{.*\});/.exec(page);
  if (!found) return null;
  const [whole, between, data] = found;
  let model: Model;
  try {
    model = JSON.parse(data);
  } catch {
    return null;
  }
  const module = `<script type="module">${between}const data = ${pack(model)};`;
  return page.replace(whole, () => module);
}

/**
 * A published page with its style and script in shared files, named by their
 * content; null with nothing to move. The template is most of a small report.
 * The artifact's report.html stays whole, so it opens alone.
 */
export function split(page: string): { page: string; files: Record<string, string> } | null {
  const script = /<script type="module">([\s\S]*?)<\/script>/.exec(page);
  const packed = script && /return model;\n\}\)\('([A-Za-z0-9+/=]+)'\)/.exec(script[1]);
  if (!script || !packed) return null;
  const files: Record<string, string> = {};
  const shared = (text: string, ending: string) => {
    const name = `${createHash('sha256').update(text).digest('hex').slice(0, 16)}.${ending}`;
    files[name] = text;
    // From runs/<run>/<job>/.
    return `../../../${ASSETS}/${name}`;
  };
  const code = script[1].replace(`('${packed[1]}')`, () => "(document.getElementById('data').textContent)");
  const js = shared(code, 'js');
  const tags = `<script type="text/plain" id="data">${packed[1]}</script>\n<script type="module" src="${js}"></script>`;
  const small = page
    .replace(script[0], () => tags)
    .replace(/<style>([\s\S]*?)<\/style>/, (_, css: string) => `<link rel="stylesheet" href="${shared(css, 'css')}">`);
  return { page: small, files };
}

/**
 * Where an earlier run's report is: under the Pages site, by run and job.
 *
 * @param base the site's address, e.g. https://jbhirsh.github.io/sift
 * @param runId
 * @param artifact the job's artifact name (history.ts artifactName)
 */
export function reportUrl(base: string, runId: number | string, artifact: string) {
  return `${base.replace(/\/+$/, '')}/runs/${runId}/${artifact.replace(/^job-summary-/, '')}/`;
}

/**
 * The Pages site's address for a repository: GitHub's default for it.
 *
 * @param repo owner/name
 */
export function pagesBase(repo: string) {
  const [owner, name] = repo.split('/');
  if (!owner || !name) return '';
  return name.toLowerCase() === `${owner.toLowerCase()}.github.io`
    ? `https://${name.toLowerCase()}`
    : `https://${owner.toLowerCase()}.github.io/${name}`;
}
