// What visual review keeps in the description (ci#144): a hidden record line in its block. It also says which edits
// are its own. Pure and light, as the find job installs nothing.
//
//     <!-- visual-review:upload sha=<head> fingerprint=<8 hex> format=<n> layout=<8 hex> run=<id> assets=<id>,<id> page=<run>.<artifact>.<until> slots=<8 hex> -->

import { createHash } from 'node:crypto';
import { blocks, placedSlots } from '../describe/describe.ts';
import { must } from '../lib/must.ts';

/**
 * The bot's name in its block and slots. Their edits start no `pull_request` review (find.ts).
 * A description run's review sends no pictures twice, and re-places added or removed slots.
 */
export const BOT = 'visual-review';

/**
 * What the record line says. `sha` is the head; `run` the screenshot run. Matching fingerprint,
 * format and layout re-render from `assets` (table.ts's pick order), uploading nothing.
 */
export type Record = {
  sha: string;
  fingerprint: string;
  format: number;
  layout: string;
  run: number;
  assets: string[];
  page?: string;
  /** The slots the table was placed with (`slotKey`). */
  slots?: string;
};

/** Where a before-and-after page is, and until when. */
export type Page = { run: number; artifact: number; until: string; gifs?: string };

export function pageId({ run, artifact, until, gifs }: Page) {
  return `${run}.${artifact}.${until}${gifs ? `.${gifs}` : ''}`;
}

export function parsePage(id: string): Page {
  const [run, artifact, until, gifs] = id.split('.');
  return { run: Number(run), artifact: Number(artifact), until: must(until), ...(gifs ? { gifs } : {}) };
}

/** Which of visual review's slots a description has, or '' for none. */
export function slotKey(body: string) {
  const slots = [...placedSlots(blocks.write(body, BOT, ''), BOT)].sort();
  return slots.length === 0 ? '' : createHash('sha256').update(slots.join('\n')).digest('hex').slice(0, 8);
}

/**
 * The record line for a result. The PR's author can edit it: it only decides re-uploads and links,
 * never `PR / Visual changes`. That reads the rule's source alone (lib/status-source.ts).
 */
export function recordLine({ sha, fingerprint, format, layout, run, assets, page, slots }: Record) {
  return `<!-- visual-review:upload sha=${sha} fingerprint=${fingerprint} format=${format} layout=${layout} run=${run} assets=${assets.join(',')}${page ? ` page=${page}` : ''}${slots ? ` slots=${slots}` : ''} -->`;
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
    /^<!-- visual-review:upload sha=([0-9a-f]{40}) fingerprint=([0-9a-f]{8}) format=(\d{1,4}) layout=([0-9a-f]{8}) run=(\d{1,20}) assets=([0-9a-f,-]*)(?: page=(\d{1,20}\.\d{1,20}\.\d{4}-\d{2}-\d{2}(?:\.[0-9a-f]{8})?))?(?: slots=([0-9a-f]{8}))? -->$/m;
  const m = line.exec(body.slice(at.from, at.to));
  if (!m) return null;
  const assets = m[6] === '' ? [] : must(m[6]).split(',');
  // an attachment's id, as GitHub gives it in a `user-attachments/assets/<id>` link
  if (!assets.every((a) => /^[0-9a-f][0-9a-f-]{7,63}$/.test(a))) return null;
  return {
    sha: must(m[1]),
    fingerprint: must(m[2]),
    format: Number(m[3]),
    layout: must(m[4]),
    run: Number(m[5]),
    assets,
    ...(m[7] ? { page: m[7] } : {}),
    ...(m[8] ? { slots: m[8] } : {}),
  };
}

/** The link to an attachment by its id. */
export function assetLink(id: string) {
  return `https://github.com/user-attachments/assets/${id}`;
}

/**
 * The description without visual review's block, slots emptied (markers kept), end trimmed: a real
 * edit must change this.
 */
export function outsideOwnBlocks(body: string) {
  return body
    .replace(/<!-- describe:visual-review -->[\s\S]*?<!-- \/describe:visual-review -->/g, '')
    .replace(/(<!-- describe:visual-review:([^\s<>]+) -->)[\s\S]*?(<!-- \/describe:visual-review:\2 -->)/g, '$1$3')
    .trimEnd();
}
