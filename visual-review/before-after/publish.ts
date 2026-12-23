// Puts the before-and-after page (ci#379) on the run and its link in the table's hand-off: run.ts
// calls it after a review that handed something off. The page is uploaded as one file, unzipped
// (`skipArchive`), so GitHub shows it in the browser rather than as a download; it needs the run's
// runtime token, which action.yml passes on. When it can't be made or uploaded, the table goes
// up with what it linked before, and the job fails saying why.

import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { PAGE_MARK, dayOf, pageLine, noPageLine } from '../table.ts';
import { pageId } from '../record.ts';
import { gifGroup, gifKey } from './gifs.ts';
import type { Handoff, PageRequest } from '../review.ts';
import type { Api } from '../../lib/comment.ts';

/** Uploads one file as a run artifact, giving its id. */
export type Upload = (name: string, file: string) => Promise<number>;

/** Builds the page's HTML, and says which GIFs it couldn't have. */
export type Build = (
  request: PageRequest,
  options: { title: string; until: string; repo: string },
) => Promise<{ html: string; missing: string[] }>;

/** How long GitHub keeps the file: its longest for a public repository. */
export const KEPT_DAYS = 90;

const DAY = 86_400_000;

export const buildPage: Build = async (request, { title, until, repo }) => {
  const [{ webp }, { model }, { pageHtml }, { PIXELS }] = await Promise.all([
    import('./encode.ts'),
    import('./model.ts'),
    import('./html.ts'),
    import('../../lib/pixels.ts'),
  ]);
  const pages = await model({ ...request, pixels: PIXELS, encode: await webp() });
  const { kind, number, gifs: refs } = request;
  const { group, missing } = await gifGroup({ refs, repo, kind, number });
  return { html: pageHtml({ title, pages: group ? [...pages, group] : pages, until }), missing };
};

export const uploadFile: Upload = async (name, file) => {
  const { DefaultArtifactClient } = await import('@actions/artifact');
  const { id } = await new DefaultArtifactClient().uploadArtifact(name, [file], path.dirname(file), {
    skipArchive: true,
    retentionDays: KEPT_DAYS,
  });
  if (!id) throw new Error('the upload named no artifact');
  return id;
};

/**
 * Builds and uploads the page, and writes its link into `<handoffDir>/attach.json`.
 *
 * @param options `repo`: owner/name; `runId`: the run the file is uploaded to; `attempt`: that
 *   run's attempt, as GitHub refuses a second file of one name in a run
 */
export async function addPage({
  request,
  handoffDir,
  repo,
  runId,
  attempt = '1',
  api,
  build = buildPage,
  upload = uploadFile,
  now = Date.now(),
}: {
  request: PageRequest;
  handoffDir: string;
  repo: string;
  runId: string;
  attempt?: string;
  api: Api;
  build?: Build;
  upload?: Upload;
  now?: number;
}) {
  const file = path.join(handoffDir, 'attach.json');
  const write = (change: (h: Handoff) => void) => {
    const handoff = JSON.parse(readFileSync(file, 'utf8')) as Handoff;
    change(handoff);
    writeFileSync(file, JSON.stringify(handoff));
  };
  try {
    const name = `before-after-${request.kind}-${request.number}-${request.run}-${attempt}.html`;
    const out = path.join(mkdtempSync(path.join(tmpdir(), 'page-')), name);
    const expected = new Date(now + KEPT_DAYS * DAY).toISOString();
    const title = `${repo.slice(repo.indexOf('/') + 1)}#${request.number}`;
    const { html, missing } = await build(request, { title, until: dayOf(expected), repo });
    for (const gif of missing) console.log(`::warning::a GIF isn't on the before-and-after page: ${gif}`);
    writeFileSync(out, html);
    const id = await upload(name, out);
    // a repository may keep artifacts for less than was asked: GitHub says until when
    const made = api('GET', `repos/${repo}/actions/artifacts/${id}`) as { expires_at?: string };
    const until = (made.expires_at ?? expected).slice(0, 10);
    const page = { run: Number(runId), artifact: id, until };
    write((h) => {
      // a page short of a GIF names none, so the next review makes it again
      h.record.page = pageId({ ...page, gifs: missing.length ? '' : gifKey(request.gifs) });
      h.section = h.section.replaceAll(PAGE_MARK, () => pageLine(repo, page));
    });
  } catch (error) {
    write((h) => {
      h.section = h.section.replaceAll(PAGE_MARK, () => noPageLine(request));
    });
    throw new Error(`the before-and-after page couldn't be made: ${(error as Error).message}`, { cause: error });
  }
}
