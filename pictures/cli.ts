// Attaches pictures a CI run made, as a `<!-- pictures:<block> -->` table in an issue or PR
// description (ci#60). So a Claude session, which can't upload, gets its mockups into a plan's
// issue. pictures/attach/action.yml runs it in the artifact's folder.
//
//   node pictures/cli.ts
//
// Files upload through a host PR whose description may be overwritten, as `--attach` was once
// PR-only. gh 2.104 takes it on `gh issue edit` too (ci#144's V10), but this route is unchanged.

import { rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { attachToDescription, attachmentLinksIn } from '../lib/attach.ts';
import { blocksFor } from '../lib/blocks.ts';
import { ghIn } from '../lib/gh.ts';
import { checkFiles } from './files.ts';
import { parseInputs } from './inputs.ts';
import { hostBlock, pictureTable } from './table.ts';
import type { Command } from '../lib/gh.ts';
import { must } from '../lib/must.ts';

/** The blocks this tool keeps: `<!-- pictures:<block> -->`. */
const blocks = blocksFor('pictures');

/** What main is handed, for tests. */
export type Context = {
  env?: Record<string, string | undefined>;
  /** the artifact's folder */
  cwd?: string;
  /** runs gh in `cwd` */
  gh?: Command;
  log?: (line: string) => void;
};

/**
 * Attaches the pictures; returns the target's URL.
 */
export function main(context: Context = {}) {
  const { env = process.env, cwd = process.cwd(), gh = ghIn(cwd), log = console.log } = context;
  const inputs = parseInputs(env);
  const { repo, target, hostPr, block, files } = inputs;
  if (!env.GH_TOKEN) {
    throw new Error(
      "pictures: no token to attach with: pass a person's token, such as the app's BOT_PR_TOKEN (the Actions token can't attach)",
    );
  }
  // It runs none of the app's code and checks nothing out: the artifact's files are only bytes.
  // GH_TOKEN is a person's (the Actions token can't attach), for gh alone.
  checkFiles(cwd, files);

  const issue = (n: string) =>
    JSON.parse(gh(['api', `repos/${repo}/issues/${n}`]).stdout) as {
      html_url: string;
      pull_request?: unknown;
    };
  const host = issue(hostPr);
  if (!host.pull_request) throw new Error(`pictures: HOST_PR #${hostPr} is an issue, not a PR`);
  const goal = target === hostPr ? host : issue(target);
  const kind = goal.pull_request ? 'pr' : 'issue';

  const view = (what: 'pr' | 'issue', n: string) =>
    (
      JSON.parse(gh([what, 'view', n, '--repo', repo, '--json', 'body']).stdout) as {
        body: string | null;
      }
    ).body ?? '';

  // The host's block gets one `![caption](./file)` line a picture, which `--attach` rewrites to URLs
  // (lib/attach.ts, at most 50 an edit). gh has no conditional write, so runs editing one
  // description take turns (action.yml).
  const was = view('pr', hostPr);
  const after = attachToDescription({
    repo,
    pr: hostPr,
    cwd,
    files: files.map((f) => f.path),
    was,
    body: blocks.write(was, block, hostBlock(files, inputs)),
    view: () => view('pr', hostPr),
    gh,
    prefix: 'pictures',
    noun: 'picture',
    log,
    // Only this run's block: another's leftover elsewhere on a shared host isn't its own.
    span: (text) => {
      const at = blocks.find(text, block);
      return at ? text.slice(at.from, at.to) : '';
    },
  });

  // Exactly one attachment link a file, in order, or stop. Nothing fetches them: a link can 404 for
  // a moment before going live (lib/attach.ts).
  const found = blocks.find(after, block);
  const links = found ? attachmentLinksIn(after.slice(found.from, found.to)) : [];
  if (links.length !== files.length) {
    throw new Error(
      `pictures: #${hostPr}'s pictures:${block} block links ${links.length} attachment(s), not the ${files.length} attached`,
    );
  }

  const table = pictureTable(
    links.map((url, i) => ({ url, caption: must(files[i]).caption })),
    inputs,
  );
  // A plain edit, no `--attach`, for an issue or PR (the issues API sets `pull_request` on a PR). A
  // target that is the host gets its block rewritten in a second edit.
  const body = blocks.write(view(kind, target), block, table);
  const bodyFile = path.join(cwd, `.pictures-target-${target}.md`);
  try {
    writeFileSync(bodyFile, body);
    gh([kind, 'edit', target, '--repo', repo, '--body-file', bodyFile]);
  } finally {
    rmSync(bodyFile, { force: true });
  }
  log(`pictures: ${files.length} picture(s) in ${goal.html_url}`);
  return goal.html_url;
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  Promise.resolve()
    .then(() => main())
    .catch((error: unknown) => {
      console.error(error instanceof Error ? error.message : error);
      if (error instanceof Error && error.cause instanceof Error) console.error(error.cause.message);
      process.exitCode = 1;
    });
}
