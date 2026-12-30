// The attach job of visual review (ci#144). It puts review.ts's table (artifact `visual-review-attach-<kind>-<number>-<run>`) into
// the PR or mockup issue description, with no comment. It runs no PR code: the hand-off is data, checked here.
//
//     node attach.ts
//     node attach.ts pictures
//
// `pictures` prints the hand-off's picture count, for the action's gh check. The job needs GH_TOKEN, UPLOAD_TOKEN,
// GITHUB_REPOSITORY, HANDOFF_DIR, ARTIFACT, GITHUB_RUN_ID, KIND and NUMBER.

import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { attachToDescription } from '../lib/attach.ts';
import { ghApi } from '../lib/comment.ts';
import { commandIn } from '../lib/gh.ts';
import { blocks, place } from '../describe/describe.ts';
import { BOT, assetLink, parseRecord, recordLine } from './record.ts';
import type { Handoff } from './review-types.ts';
import type { Api } from '../lib/comment.ts';
import type { Command } from '../lib/gh.ts';
import { isMain } from '../lib/entry.ts';
import { must } from '../lib/must.ts';

/** A picture's file in the hand-off: `01.png` to `50.png`. */
const PICTURE = /^\d{2}\.png$/;
const SHA = /^[0-9a-f]{40}$/;
const HEX8 = /^[0-9a-f]{8}$/;
const ASSET = /^[0-9a-f][0-9a-f-]{7,63}$/;

/**
 * The hand-off in `dir`, checked, or null when the review handed none.
 *
 * @param dir
 * @param target the matrix target it must be for
 */
export function readHandoff(dir: string, target?: { kind: string; number: number }): Handoff | null {
  const file = path.join(dir, 'attach.json');
  if (!existsSync(file)) return null;
  const h = JSON.parse(readFileSync(file, 'utf8')) as Record<string, unknown>;
  const r = (h.record ?? {}) as Record<string, unknown>;
  const whole = (n: unknown) => Number.isInteger(n) && Number(n) > 0;
  const strings = (v: unknown, re: RegExp) => Array.isArray(v) && v.every((x) => typeof x === 'string' && re.test(x));
  const ok =
    h.version === 1 &&
    (h.kind === 'pr' || h.kind === 'issue') &&
    whole(h.number) &&
    whole(h.run) &&
    typeof h.head === 'string' &&
    SHA.test(h.head) &&
    typeof r.sha === 'string' &&
    SHA.test(r.sha) &&
    typeof r.fingerprint === 'string' &&
    HEX8.test(r.fingerprint) &&
    typeof r.layout === 'string' &&
    HEX8.test(r.layout) &&
    whole(r.format) &&
    whole(r.run) &&
    (r.slots === undefined || (typeof r.slots === 'string' && HEX8.test(r.slots))) &&
    typeof h.section === 'string' &&
    strings(h.pictures, PICTURE) &&
    strings(h.assets, ASSET) &&
    strings(h.legacy, /^\S+$/);
  if (!ok) throw new Error(`visual-review: ${file} isn't a hand-off from the review job`);
  if (target && (h.kind !== target.kind || h.number !== target.number)) {
    throw new Error(
      `visual-review: the hand-off is for ${h.kind as string} #${h.number as number}, not ${target.kind} #${target.number}`,
    );
  }
  const handoff = h as unknown as Handoff;
  for (const p of handoff.pictures) {
    if (!existsSync(path.join(dir, p))) throw new Error(`visual-review: the hand-off lacks ${p}`);
  }
  return handoff;
}

/**
 * The text of visual review's block in a description, markers included, or ''.
 */
const ownBlock = (body: string) => {
  const at = blocks.find(body, BOT);
  return at ? body.slice(at.from, at.to) : '';
};

/** An image gh rewrote, in edit 1's block: `![01](https://github.com/user-attachments/assets/<id>)`. */
const UPLOADED = /^!\[(\d{2})\]\(https:\/\/github\.com\/user-attachments\/assets\/([0-9a-f-]{8,64})\)$/gm;

/**
 * The description as edit 1 meant it, without gh's appendix. `body` is cut where `meant` ends if
 * only attachment images follow. Otherwise someone else edited, so keep `body`.
 *
 * @param body as gh left it
 * @param meant what was written, links swapped in
 */
export function withoutAppended(body: string, meant: string) {
  const head = meant.trimEnd();
  if (!body.startsWith(head)) return body;
  const tail = body.slice(head.length);
  return /^(\s*!\[[^\]\n]*\]\(https:\/\/github\.com\/user-attachments\/assets\/[0-9a-f-]+\))+\s*$/.test(tail)
    ? `${head}\n`
    : body;
}

/** What attach needs from GitHub. */
export type Io = {
  /** owner/name */
  repo: string;
  /** the hand-off's folder, where gh runs */
  dir: string;
  /** the Actions token's REST API */
  api: Api;
  /** gh with BOT_PR_TOKEN, in `dir` */
  gh: Command;
  /** marks a comment outdated (the Actions token) */
  hide: (nodeId: string) => void;
  log: (line: string) => void;
};

/** Why a PR's run no longer holds: it has moved on from the shot head. */
function stalePr(h: Handoff, io: Io): string | undefined {
  const pr = io.api('GET', `repos/${io.repo}/pulls/${h.number}`) as { head: { sha: string } };
  return pr.head.sha === h.head ? undefined : `#${h.number} has moved on from ${h.head.slice(0, 7)}: edits nothing`;
}

/** Why a mockup's issue no longer takes it: closed, a PR, or showing a newer run. */
function staleIssue(h: Handoff, io: Io, route: string): string | undefined {
  const issue = io.api('GET', route) as { state?: string; pull_request?: unknown; body?: string | null };
  if (issue.state !== 'open' || issue.pull_request) return `#${h.number} is no open issue now: edits nothing`;
  const newer = parseRecord(issue.body ?? '');
  return newer && newer.run > h.run ? `#${h.number} shows mockup run ${newer.run}, newer than ${h.run}` : undefined;
}

/**
 * Edit 1 uses BOT_PR_TOKEN, the only kind GitHub lets attach: the record line plus `![01](./01.png)` per
 * picture, which `gh pr edit --attach` uploads. Returns the section and assets with the links it got.
 */
function upload(h: Handoff, io: Io, { read, section }: { read: () => string; section: string }) {
  const was = read();
  // gh rewrites only Markdown images, never `<img src>`, appending unreferenced files at the end
  // (ci#144's V1). So each file is referenced once and must read back linked.
  const stem = (file: string) => file.slice(0, -'.png'.length);
  const staged = blocks.write(
    was,
    BOT,
    [recordLine({ ...h.record, assets: [] }), ...h.pictures.map((p) => `![${stem(p)}](./${p})`)].join('\n'),
  );
  const after = attachToDescription({
    repo: io.repo,
    pr: String(h.number),
    kind: h.kind,
    cwd: io.dir,
    files: h.pictures,
    was,
    body: staged,
    view: read,
    gh: io.gh,
    prefix: 'visual-review',
    noun: 'picture',
    log: io.log,
    span: ownBlock,
  });
  const ids: Map<string, string> = new Map();
  for (const m of ownBlock(after).matchAll(UPLOADED)) ids.set(must(m[1]), must(m[2]));
  const missing = h.pictures.filter((p) => !ids.has(stem(p)));
  if (missing.length > 0) {
    throw new Error(
      `visual-review: after the upload, #${h.number}'s description has no link for ${missing.join(', ')}`,
    );
  }
  const assets = h.pictures.map((p) => ids.get(stem(p)) as string);
  let linked = section;
  let meant = staged;
  h.pictures.forEach((p, i) => {
    linked = linked.replaceAll(`"./${p}"`, `"${assetLink(must(assets[i]))}"`);
    meant = meant.replace(`](./${p})`, `](${assetLink(must(assets[i]))})`);
  });
  const tidied = withoutAppended(after, meant);
  return { section: linked, assets, tidy: (body: string) => (body === after ? tidied : body) };
}

/**
 * Puts a hand-off into its description. Returns 'stale' when the head check stopped it, 'written'
 * when the description changed, 'unchanged' when not. Shares PR GIFs' attach group; re-reading
 * before writing keeps GIF blocks.
 */
export function attach(h: Handoff, io: Io): 'stale' | 'written' | 'unchanged' {
  const route = `repos/${io.repo}/issues/${h.number}`;
  const read = () => String((io.api('GET', route) as { body?: string | null }).body ?? '');
  const stale = h.kind === 'pr' ? stalePr(h, io) : staleIssue(h, io, route);
  if (stale) {
    io.log(`visual-review: ${stale}`);
    return 'stale';
  }

  // Hide old comments (with the Actions token) before writing the record. Once it records the new
  // form, no review lists them again.
  for (const id of h.legacy) io.hide(id);
  if (h.legacy.length > 0) {
    io.log(`visual-review: hid ${h.legacy.length} upload comment(s) from before ci#144`);
  }
  // Edit 2 uses the Actions token, which starts no workflow, placing the finished table
  // (describe.ts). Edit 1 starts PR description once. Visual review skips it, or
  // sends no pictures again (review.ts).
  let { section, assets } = h;
  let tidy: (body: string) => string = (body) => body;
  // Edit 1 uses BOT_PR_TOKEN, the only kind GitHub lets attach: the record line plus
  // `![01](./01.png)` per picture, which `gh pr edit --attach` uploads.
  if (h.pictures.length > 0) {
    const up = upload(h, io, { read, section });
    ({ section, assets, tidy } = up);
  }
  const written = place(
    {
      body: read,
      write: (body) => {
        io.api('PATCH', route, { body });
      },
      log: io.log,
    },
    BOT,
    `${recordLine({ ...h.record, assets })}\n${section}`,
    tidy,
  );
  return written ? 'written' : 'unchanged';
}

/** Hides a comment as outdated, through gh's GraphQL, with the job's GH_TOKEN. */
function minimize(nodeId: string) {
  execFileSync(
    'gh',
    [
      'api',
      'graphql',
      '-f',
      'query=mutation($id: ID!) { minimizeComment(input: { subjectId: $id, classifier: OUTDATED }) { clientMutationId } }',
      '-f',
      `id=${nodeId}`,
    ],
    { stdio: ['ignore', 'ignore', 'inherit'], timeout: 30_000 },
  );
}

/**
 * GH_TOKEN is the Actions token; UPLOAD_TOKEN is BOT_PR_TOKEN. HANDOFF_DIR may be absent; ARTIFACT
 * and GITHUB_RUN_ID tell that from a failed download. KIND and NUMBER are the expected target.
 *
 * @param env
 * @param seams for the tests
 */
export function main(
  env: Record<string, string | undefined>,
  { api = ghApi, hide = minimize }: { api?: Api; hide?: (nodeId: string) => void } = {},
) {
  const dir = env.HANDOFF_DIR ?? '';
  const repo = env.GITHUB_REPOSITORY ?? '';
  if (!dir || !/^[\w.-]+\/[\w.-]+$/.test(repo)) {
    throw new Error('visual-review attach needs HANDOFF_DIR and GITHUB_REPOSITORY');
  }
  const target = { kind: env.KIND ?? '', number: Number(env.NUMBER) };
  const h = existsSync(dir) ? readHandoff(dir, target) : null;
  if (!h) {
    // The download step can't fail, as a review with nothing uploads no artifact. So a failed
    // download is detected here.
    const found = api(
      'GET',
      `repos/${repo}/actions/runs/${env.GITHUB_RUN_ID}/artifacts?name=${encodeURIComponent(env.ARTIFACT ?? '')}`,
    ) as { total_count?: number };
    if ((found.total_count ?? 0) > 0) {
      throw new Error(
        `visual-review: the review handed off ${env.ARTIFACT}, but it didn't download: run this job again`,
      );
    }
    console.log('visual-review: the review handed nothing off: nothing to attach');
    return null;
  }
  const upload = env.UPLOAD_TOKEN ?? '';
  if (!upload && h.pictures.length > 0) {
    throw new Error('BOT_PR_TOKEN is missing: visual review uploads its pictures with it');
  }
  const inDir = commandIn('gh', dir);
  return attach(h, {
    repo,
    dir,
    api,
    gh: (args, options) => inDir(args, { ...options, env: { ...process.env, GH_TOKEN: upload } }),
    hide,
    log: console.log,
  });
}

if (isMain(import.meta.url)) {
  if (process.argv[2] === 'pictures') {
    const dir = process.env.HANDOFF_DIR ?? '';
    console.log(existsSync(dir) ? (readHandoff(dir)?.pictures.length ?? 0) : 0);
  } else {
    main(process.env);
  }
}
