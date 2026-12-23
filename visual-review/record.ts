// What visual review keeps in the description it writes (ci#144), in place
// of the upload comment it used to post: a hidden record line at the start
// of its block, and the rule for which edits of the description are its own.
// Pure, and light enough for the find job, which installs nothing.
//
// The record line says which result the block shows and where its pictures
// are:
//
//   <!-- visual-review:upload sha=<head> fingerprint=<8 hex> format=<n> layout=<8 hex> run=<id> assets=<id>,<id> page=<run>.<artifact>.<until> -->
//
//   - sha, the head the result was found on; run, the screenshot run;
//   - fingerprint, format and layout decide whether a new result needs a new
//     upload (review.ts): all three the same, the review re-renders the
//     table from `assets` instead, so a slot added later fills with no
//     upload;
//   - assets, the attachment ids, in the order the review picks its
//     pictures (table.ts's pick);
//   - page, when there is one, the before-and-after page (before-after/publish.ts): the run
//     it was uploaded to, its artifact, the day GitHub deletes it and, when it holds GIFs,
//     which (before-after/gifs.ts): other GIFs need another page.
// It is read from the description, which the PR's author can edit, so it
// only ever decides whether to upload again and which links to re-render
// with: editing it can make the PR's own table stale, never change what
// `Visual changes` says, which reads only the Actions token's statuses.
//
// An edit of the description that changes only visual review's block (its
// first upload adds it, at the end) and the contents of its slots (their
// markers kept) is the upload's own, and starts no review (find.ts): judged
// by the text, never by who edited, as BOT_PR_TOKEN is the owner's account.
// A slot added or removed is an author's edit, and is reviewed.

import { blocks } from '../describe/describe.ts';

/** The bot's name in its description block and slots. */
export const BOT = 'visual-review';

/** What the record line says. */
export type Record = {
  sha: string;
  fingerprint: string;
  format: number;
  layout: string;
  run: number;
  assets: string[];
  page?: string;
};

/** Where a before-and-after page is, and until when. */
export type Page = { run: number; artifact: number; until: string; gifs?: string };

export function pageId({ run, artifact, until, gifs }: Page) {
  return `${run}.${artifact}.${until}${gifs ? `.${gifs}` : ''}`;
}

export function parsePage(id: string): Page {
  const [run, artifact, until, gifs] = id.split('.');
  return { run: Number(run), artifact: Number(artifact), until, ...(gifs ? { gifs } : {}) };
}

/**
 * The record line for a result.
 */
export function recordLine({ sha, fingerprint, format, layout, run, assets, page }: Record) {
  return `<!-- visual-review:upload sha=${sha} fingerprint=${fingerprint} format=${format} layout=${layout} run=${run} assets=${assets.join(',')}${page ? ` page=${page}` : ''} -->`;
}

/**
 * The record in a description's visual-review block, or null when it has
 * none (or none that reads as one).
 */
export function parseRecord(body: string): Record | null {
  const at = blocks.find(body, BOT);
  if (!at) return null;
  // Made here, not once for the module, so a mutation test reaches them.
  const line =
    /^<!-- visual-review:upload sha=([0-9a-f]{40}) fingerprint=([0-9a-f]{8}) format=(\d{1,4}) layout=([0-9a-f]{8}) run=(\d{1,20}) assets=([0-9a-f,-]*)(?: page=(\d{1,20}\.\d{1,20}\.\d{4}-\d{2}-\d{2}(?:\.[0-9a-f]{8})?))? -->$/m;
  const m = line.exec(body.slice(at.from, at.to));
  if (!m) return null;
  const assets = m[6] === '' ? [] : m[6].split(',');
  // an attachment's id, as GitHub gives it in a `user-attachments/assets/<id>` link
  if (!assets.every((a) => /^[0-9a-f][0-9a-f-]{7,63}$/.test(a))) return null;
  return {
    sha: m[1],
    fingerprint: m[2],
    format: Number(m[3]),
    layout: m[4],
    run: Number(m[5]),
    assets,
    ...(m[7] ? { page: m[7] } : {}),
  };
}

/** The link to an attachment by its id. */
export function assetLink(id: string) {
  return `https://github.com/user-attachments/assets/${id}`;
}

/**
 * A description without visual review's block, its slots emptied (their
 * marker lines kept) and its end trimmed: what an edit must change for it
 * to be more than the upload's own.
 */
export function outsideOwnBlocks(body: string) {
  return body
    .replace(/<!-- describe:visual-review -->[\s\S]*?<!-- \/describe:visual-review -->/g, '')
    .replace(/(<!-- describe:visual-review:([^\s<>]+) -->)[\s\S]*?(<!-- \/describe:visual-review:\2 -->)/g, '$1$3')
    .trimEnd();
}
