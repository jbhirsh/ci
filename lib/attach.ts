// Attaches files to a PR or issue with gh, for gif, pictures and visual review.
// attachToDescription rewrites local references to URLs (ci#33 T1).
//
// Reference each file once, as a Markdown image: gh ignores `<img>`, and appends
// unreferenced ones (ci#144). Needs a person's token.

import { rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import type { Command } from './gh.ts';

/** The most files one `gh pr edit --attach` (or `gh issue edit`) takes, per gh's manual. */
export const ATTACH_LIMIT = 50;

/** The largest image GitHub takes as an attachment (its docs: 10 MB). */
export const ATTACH_MAX_BYTES = 10 * 1024 * 1024;

/**
 * The attachment links in a span of a description, in order.
 */
export function attachmentLinksIn(text: string) {
  return [...text.matchAll(/https:\/\/github\.com\/user-attachments\/assets\/[\w-]+/g)].map((m) => m[0]);
}

// At most ATTACH_LIMIT an edit, rereading between to keep links, then checks none stayed local.
// Links aren't fetched: they can 404 briefly (ci#144), and no timer retries (ci#58, ci#164). Needs
// gh 2.99, or 2.104 for issues.

/**
 * Writes `body` into the description, uploading `files`. With nothing to
 * attach, edits only on change.
 *
 * @param options
 *   files: referenced `](./<file>)`, under `cwd`.
 *   was: `body`'s source.
 *   span: the part checked for leftovers.
 */
export function attachToDescription({
  repo,
  pr,
  kind = 'pr',
  cwd,
  files,
  was,
  body,
  view,
  gh,
  prefix,
  noun,
  log,
  span = (text) => text,
}: {
  repo: string;
  pr: string;
  kind?: 'pr' | 'issue';
  cwd: string;
  files: readonly string[];
  was: string;
  body: string;
  view: () => string;
  gh: Command;
  prefix: string;
  noun: string;
  log: (line: string) => void;
  span?: (body: string) => string;
}) {
  if (files.length === 0 && body === was) {
    log(`${prefix}: #${pr}'s description needs no change`);
    return was;
  }
  const bodyFile = path.join(cwd, `.${prefix}-body-${pr}.md`);
  try {
    // One edit at least: a change with nothing to attach (a block dropped).
    for (let i = 0; i < Math.max(files.length, 1); i += ATTACH_LIMIT) {
      if (i > 0) body = view();
      writeFileSync(bodyFile, body);
      const batch = files.slice(i, i + ATTACH_LIMIT);
      try {
        gh([
          kind,
          'edit',
          pr,
          '--repo',
          repo,
          '--body-file',
          bodyFile,
          ...batch.flatMap((file) => ['--attach', `./${file}`]),
        ]);
      } catch (error) {
        throw new Error(
          `${prefix}: attaching to #${pr} stopped after ${i} of ${files.length} ${noun}s; its description may still reference the rest locally (./…): run it again to attach them`,
          { cause: error },
        );
      }
    }
  } finally {
    rmSync(bodyFile, { force: true });
  }
  const after = view();
  const mine = span(after);
  const local = files.filter((file) => mine.includes(`](./${file})`));
  if (local.length > 0) {
    throw new Error(
      `${prefix}: gh uploaded the ${noun}s but left ${local.join(', ')} referenced locally in #${pr}'s description: gh's --attach no longer rewrites references as lib/attach.ts expects`,
    );
  }
  log(
    files.length > 0
      ? `${prefix}: attached ${files.length} ${noun}${files.length === 1 ? '' : 's'} to #${pr}'s description`
      : `${prefix}: updated #${pr}'s description`,
  );
  return after;
}
