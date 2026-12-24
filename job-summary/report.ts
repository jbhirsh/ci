// One job run's report page: report.html with model.ts's model written into its
// script, so it loads nothing else. publish.ts puts it on Pages.

import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Model } from './model.ts';

/** How many days of reports the Pages site keeps (publish.ts prunes older). */
export const KEEP_DAYS = 30;

// The marker the model replaces: a script value, not a JSON element read
// from the DOM.
const SLOT = /\/\* __REPORT_DATA__ \*\/ null/;

/**
 * The page's template.
 */
export function template(): string {
  return readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), 'report.html'), 'utf8');
}

/**
 * JSON safe inside a script: "<" and JavaScript's line-end characters are escaped, so "</script>" can't end it.
 */
export function scriptJson(value: unknown) {
  return JSON.stringify(value)
    .replace(/</g, '\\u003c')
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029');
}

/**
 * The page, with the model in it.
 *
 * @param model
 * @param page the template
 */
export function report(model: Model, page: string = template()) {
  if (!SLOT.test(page)) throw new Error('report.html has no data slot');
  return page.replace(SLOT, () => scriptJson(model));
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
