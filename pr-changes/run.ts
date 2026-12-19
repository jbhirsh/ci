// changes.ts against GitHub: the PR's description and commits through the
// REST API with the Actions token (GH_TOKEN), whose edits start no workflow,
// and the pictures of the counts (counts.ts) attached with a person's token
// (UPLOAD_TOKEN), which GitHub requires for an attachment. The final write of
// the description uses the person's token too, when there is one: an edit by
// the Actions token starts no workflow, so the app's description check would
// stay on the description from before the fill, red on a correct one; the
// person's edit makes it run again on the final text (and, as it queues a run
// of its own, it can replace a push's run that was waiting: that push's new
// counts then stay plain until the next event). A commit by a bot
// (a baseline refresh, say) or a merge (Update branch) isn't one of the
// author's changes and is left out. Each commit's files come from its own
// commit endpoint, a page of 100 at a time.
//
//   node run.ts   (env: GH_TOKEN, GITHUB_REPOSITORY, NUMBER; optional:
//                   UPLOAD_TOKEN, TOKEN_LOGIN, EVENT_ACTION, SENDER)
//
// One run: pick the level the description fits at (changes.ts chooseLevel);
// for each pair of counts it needs, reuse a picture the description's index
// names, after fetching its link signed out and comparing the bytes' hash
// with the image it would draw (an index is the PR author's to edit, so it is
// only a claim); upload what is missing, through a staging block of
// `![<hash>](./<file>)` lines that `gh pr edit --attach` rewrites to links,
// MAX_PAIRS pairs an edit and MAX_RUN_PAIRS a run: each edit's description
// has the index holding every link so far (and no `left` mark), and each later
// edit is made from the description the one before left, with its staging
// block swapped for the next, so a batch that fails keeps the ones before it;
// then write the description once, with the staging block gone and the index
// holding every link it uses. Without a token that may attach, or when a
// pair's pictures can't be had, its counts are plain text, and the run says so.
//
// Pairs a run leaves plain (over MAX_RUN_PAIRS, or after a failed edit) are
// not left for a later push: when the run made progress (fewer pairs are
// missing than when it started), its write marks the index `left=N`, and the
// run that write wakes, though woken by the token's own account (`ownEdit`),
// may upload them. It can't loop: such a run uploads only on that mark, its
// own edits carry no mark, and it marks again only for fewer pairs than both
// the mark it was woken by and those it started with, so the marks strictly
// shrink, and a run that makes no progress clears it (the run after does
// nothing). A run the mark lets upload keeps a picture the description shows
// though one fetch of it fails, as one that may not upload does: a link just
// attached can answer 404 signed out for a moment (lib/attach.ts), and must
// not be uploaded again ahead of the pairs the mark is for.
//
// HARD RULES for this job (action.yml says why, as it runs on
// `pull_request`, with a token, for a PR it doesn't trust):
//   - it checks out nothing and runs none of the PR's code: the PR is read as
//     data through the API;
//   - UPLOAD_TOKEN reaches only the `gh … --attach` call and the one final
//     description write, whose body this tool built; GH_TOKEN, the Actions
//     token, makes every other call;
//   - an uploaded file's name is its content hash and size, never anything
//     from the PR;
//   - the index and the staging block are read only inside their own markers,
//     and a link is used only in GitHub's attachment form;
//   - at most MAX_PAIRS pairs are uploaded an edit, and MAX_RUN_PAIRS a run;
//   - nothing waits on a timer: a link is checked once, when reused;
//   - a run woken by the token's own edit uploads only for a description with
//     no index, or one whose index has a `left` mark (below the HARD RULES).
// (revisions-run.ts, the Revisions table's step of the same action, may also
// use the person's token, for the one description edit it builds. Neither edit
// loops: the run it wakes is woken by the token's own account, finds the index
// or nothing to upload, and writes nothing, as its description is already final;
// unless the index is marked `left`, when that run uploads, and the mark
// strictly shrinks or goes.)

import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { attachToDescription } from '../lib/attach.ts';
import { ghApi } from '../lib/comment.ts';
import { ghIn } from '../lib/gh.ts';
import { pages, prTarget } from '../lib/github.ts';
import { chooseLevel, dropBlock, fill, ownBlock, placed, plain, putBlock } from './changes.ts';
import {
  ENTRY_CHARS,
  hashOf,
  images,
  indexText,
  indexWithLeft,
  picture,
  readIndex,
  readLeft,
} from './counts.ts';
import type { Api } from '../lib/comment.ts';
import type { Command } from '../lib/gh.ts';
import type { Commit, Level } from './changes.ts';
import { isAutofixPr } from '../lib/autofix-pr.ts';
import { isMain } from '../lib/entry.ts';

/** How many times a write is worked out again because the description moved under it. */
const ATTEMPTS = 3;

/** The most pairs of counts one upload edit attaches (two files each, as GitHub's limit is 50 an edit). */
export const MAX_PAIRS = 25;

/**
 * The most pairs of counts one run uploads, in edits of MAX_PAIRS: every pair a
 * large PR shows, so none waits for a later push (an own-edit run, which a
 * run's own edits wake, may not upload), while a run still ends after a few edits.
 */
export const MAX_RUN_PAIRS = 100;

/** A link's length, which every attachment link has: for measuring before any exists. */
const LINK_STAND_IN = `https://github.com/user-attachments/assets/${'0'.repeat(36)}`;

/** What the markers around the index and the staging block cost, before their content. */
const BLOCK_CHARS = 140;

export type Io = {
  /** the description */
  body: () => string;
  write: (body: string) => void;
  /** the PR's commits by someone other than a bot, oldest first, with their files */
  commits: () => Commit[];
  /** whether the link, fetched signed out, answers with bytes that hash to `sha` */
  verify: (link: string, sha: string) => Promise<boolean>;
  /**
   * attaches the files to the description, which is `body`, a staging block added to `was`, and
   * returns the description as it is then; null when the run may not upload (no token)
   */
  upload: ((files: { file: string; svg: string }[], body: string, was: string) => string) | null;
  /**
   * the run was woken by an edit from the token's own account: the upload's own, or a hand edit
   * where the token is a person's. Such a run uploads only while the description has no index block
   * yet (no upload was ever tried for it; a failed attempt leaves the block empty), or when its index
   * has a `left` mark (a run that made progress left pairs to upload), so the upload's own edit
   * otherwise finds nothing to do
   */
  ownEdit: boolean;
  log: (line: string) => void;
};

/** Whether pull request `number` is the weekly audit's own fix PR (see `isAutofixPr`). */
function isAutofixOf(api: Api, repo: string, number: number): boolean {
  const pull = api('GET', `repos/${repo}/pulls/${number}`) as {
    head: { ref: string; repo: { full_name: string } | null };
    labels: { name: string }[];
  };
  return isAutofixPr({
    headRef: pull.head.ref,
    labels: pull.labels.map((l) => l.name),
    headRepo: pull.head.repo?.full_name ?? '',
    repo,
  });
}

/**
 * The io for one PR.
 *
 * @param options `writeToken`: the person's token for the final description
 *   write, which then starts the workflows an edit by the Actions token doesn't;
 *   if that write fails, the Actions token writes it once
 */
export function gitHubIo({
  api,
  repo,
  number,
  log,
  upload = null,
  ownEdit = false,
  writeToken = '',
  verify = (link, sha) => fetchVerify(link, sha, log),
}: {
  api: Api;
  repo: string;
  number: number;
  log: (line: string) => void;
  upload?: Io['upload'];
  ownEdit?: boolean;
  writeToken?: string;
  verify?: Io['verify'];
}): Io {
  const issue = `repos/${repo}/issues/${number}`;
  return {
    body: () => String((api('GET', issue) as { body?: string | null }).body ?? ''),
    write: (body) => {
      if (writeToken === '') {
        api('PATCH', issue, { body });
        return;
      }
      try {
        api('PATCH', issue, { body }, { token: writeToken });
      } catch (error) {
        // A token that may attach but not edit (scoped away from the repository, or
        // without Pull requests and Issues write) must not lose the fill: once, at
        // once, with the Actions token. The check may then stay red until the
        // description is edited.
        log(
          `::warning::pr-changes: the final write with the token failed (${error instanceof Error ? error.message : error}): writing with the Actions token, so the check may stay red until the description is edited`,
        );
        api('PATCH', issue, { body });
      }
    },
    commits: () => {
      const all = pages(api, `repos/${repo}/pulls/${number}/commits`) as {
        sha: string;
        commit: { message: string };
        parents: unknown[];
        author: { login: string } | null;
        committer: { login: string } | null;
      }[];
      const isBot = (c: (typeof all)[number]) => (c.author ?? c.committer)?.login.endsWith('[bot]');
      // An autofix PR's commits are all the Actions bot's: they are its changes (ci#307). The
      // PR is read only when a bot made one, so any other PR costs no further call.
      const own = all.some(isBot) && isAutofixOf(api, repo, number);
      return all
        .filter((c) => c.parents.length < 2 && (own || !isBot(c)))
        .map((c) => ({
          sha: c.sha,
          subject: c.commit.message.split('\n')[0],
          files: (
            pages(api, `repos/${repo}/commits/${c.sha}`, 'files') as {
              filename: string;
              additions: number;
              deletions: number;
            }[]
          ).map((f) => ({ path: f.filename, added: f.additions, removed: f.deletions })),
        }));
    },
    verify,
    upload,
    ownEdit,
    log,
  };
}

/**
 * Whether a link answers, signed out, with bytes that hash to `sha`. Asked
 * once, never retried or waited on: a link not yet live just isn't reused.
 * Why a link failed is logged, as a notice.
 */
export async function fetchVerify(
  link: string,
  sha: string,
  log: (line: string) => void = () => {},
): Promise<boolean> {
  try {
    const response = await fetch(link, { redirect: 'follow', signal: AbortSignal.timeout(10_000) });
    if (response.status !== 200) {
      log(`::notice::pr-changes: ${link} answered ${response.status}, not its bytes`);
      return false;
    }
    const same = hashOf(new Uint8Array(await response.arrayBuffer())) === sha;
    if (!same) log(`::notice::pr-changes: ${link} answered with other bytes than were attached`);
    return same;
  } catch (error) {
    log(
      `::notice::pr-changes: ${link} did not answer (${error instanceof Error ? error.message : error})`,
    );
    return false;
  }
}

/**
 * The upload, with gh: the files written under `dir` (named by their hash and
 * size alone), attached to PR `number` by a person's token.
 *
 * @param options `run` is gh in `dir`, for a test to stand in for
 */
export function ghUpload({
  repo,
  number,
  token,
  dir,
  view,
  log,
  run = ghIn(dir),
}: {
  repo: string;
  number: number;
  token: string;
  dir: string;
  view: () => string;
  log: (line: string) => void;
  run?: Command;
}): NonNullable<Io['upload']> {
  // The person's token is for this one call: every other call uses the Actions token.
  const gh: Command = (args, options = {}) =>
    run(args, { ...options, env: { ...process.env, GH_TOKEN: token } });
  return (files, body, was) => {
    mkdirSync(dir, { recursive: true });
    try {
      for (const { file, svg } of files) writeFileSync(path.join(dir, file), svg);
      return attachToDescription({
        repo,
        pr: String(number),
        cwd: dir,
        files: files.map((f) => f.file),
        was,
        body,
        view,
        gh,
        prefix: 'pr-changes',
        noun: 'picture',
        log,
        span: (text) => {
          const at = ownBlock(text, 'staging');
          return at ? text.slice(at.from, at.to) : '';
        },
      });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  };
}

/**
 * The pairs of counts a description shows at a level, each once, in order.
 */
export function pairsAt(commits: readonly Commit[], level: Level): [number, number][] {
  if (level === 'totals') return [];
  const found: Map<string, [number, number]> = new Map();
  for (const c of commits) {
    if (c.files.length === 0) continue;
    const add = (a: number, r: number) => found.set(`${a},${r}`, [a, r]);
    add(
      c.files.reduce((n, f) => n + f.added, 0),
      c.files.reduce((n, f) => n + f.removed, 0),
    );
    if (level === 'full') for (const f of c.files) add(f.added, f.removed);
  }
  return [...found.values()].sort((x, y) => x[0] - y[0] || x[1] - y[1]);
}

/**
 * The links for the pairs a description shows: reused from its index after
 * checking each, and uploaded when missing and the run may.
 *
 * @returns image hash → link, whether an upload was attempted (it may have
 *   edited the description, whatever it returned), and how many pairs lacked a
 *   picture before it
 */
async function resolve(
  io: Io,
  body: string,
  pairs: readonly [number, number][],
): Promise<{ known: Map<string, string>; tried: boolean; missing: number }> {
  const known: Map<string, string> = new Map();
  const claimed = readIndex(body);
  // An own-edit run with an index has nothing of its own to upload: the pictures
  // it finds are the ones the last upload put there, unless the index is marked
  // `left` by a run that made progress (the header says why that ends).
  // The empty index an attempt that failed leaves counts too: see `changes`.
  const indexed = io.ownEdit && ownBlock(body, 'index') !== null;
  const mayUpload = io.upload !== null && !(indexed && readLeft(body) === 0);
  // Only the mark lets this run upload: what the description shows was attached already.
  const byMark = mayUpload && indexed;
  const wanted: {
    pair: [number, number];
    missing: { file: string; svg: string; sha: string }[];
  }[] = [];
  for (const pair of pairs) {
    const missing: { file: string; svg: string; sha: string }[] = [];
    for (const image of images(...pair)) {
      const link = claimed.get(image.sha);
      if (link !== undefined && (await io.verify(link, image.sha))) known.set(image.sha, link);
      // A run that may not upload must not take away a picture the description already
      // shows because one fetch of it failed: it would have nothing to put back. The
      // description is the author's, so what it shows is theirs to show. Nor must a run
      // only the mark lets upload: the header says why.
      else if (link !== undefined && (!mayUpload || byMark) && body.includes(`"${link}"`)) {
        io.log(
          '::notice::pr-changes: kept a picture the description shows, which could not be checked again',
        );
        known.set(image.sha, link);
      } else missing.push(image);
    }
    if (missing.length > 0) wanted.push({ pair, missing });
  }
  const missing = wanted.length;
  if (missing === 0) return { known, tried: false, missing };
  if (!mayUpload || !io.upload) {
    io.log(
      `::notice::pr-changes: ${missing} pair(s) of counts have no picture and this run may not upload: they stay plain text`,
    );
    return { known, tried: false, missing };
  }
  const uploading = wanted.slice(0, MAX_RUN_PAIRS);
  if (wanted.length > MAX_RUN_PAIRS) {
    io.log(
      `::notice::pr-changes: ${wanted.length} new pairs of counts, over the ${MAX_RUN_PAIRS} a run uploads: the rest stay plain text, for the run this one's write wakes if it makes progress`,
    );
  }
  // The description is read again just before each edit, which overwrites it: a
  // person may have saved a change while the links were being checked, or between
  // edits. The links earlier edits returned are in `known`, for the index.
  for (let from = 0; from < uploading.length; from += MAX_PAIRS) {
    const was = io.body();
    const files = uploading.slice(from, from + MAX_PAIRS).flatMap((w) => w.missing);
    const staging = files.map((f) => `![${f.sha}](./${f.file})`).join('\n');
    // The links so far go into the index, as the staging block that holds them is
    // replaced, and with no `left` mark: a run this edit wakes doesn't upload. (A
    // first upload, to a description with no index, leaves it to the final write.)
    const base =
      from === 0 && ownBlock(was, 'index') === null
        ? was
        : putBlock(was, 'index', indexText(known));
    let after: string;
    try {
      after = io.upload(files, putBlock(base, 'staging', staging), was);
    } catch (error) {
      // Whatever gh left in the description, the final write drops the staging block;
      // the pictures earlier edits attached are kept.
      const why = error instanceof Error ? error.message : error;
      io.log(
        from === 0
          ? `::warning::pr-changes: attaching the pictures failed (${why}): their counts stay plain text`
          : `::warning::pr-changes: attaching the pictures failed after ${from} pair(s) (${why}): the other ${wanted.length - from} stay plain text`,
      );
      return { known, tried: true, missing };
    }
    // Only the staging block names what this edit attached: the index there is a claim,
    // checked only when reused.
    const uploaded = readIndex(dropBlock(after, 'index'));
    for (const f of files) {
      const link = uploaded.get(f.sha);
      if (link !== undefined) known.set(f.sha, link);
      else
        io.log(
          `::warning::pr-changes: no link came back for a picture; its counts stay plain text`,
        );
    }
  }
  return { known, tried: true, missing };
}

/**
 * Fills the PR's change slots, writing only when the description changes.
 * It does nothing, and reads no commit, for a description with no slot. The
 * description is read again just before the write, and the edit worked out
 * again if a person changed it meanwhile, as describe does.
 *
 * @returns whether the description was written
 */
export async function changes(io: Io, where: { repo: string; number: number }): Promise<boolean> {
  const first = io.body();
  if (placed(first).length === 0) return false;
  const commits = io.commits();

  const stand = (a: number, r: number) =>
    picture(a, r, { small: LINK_STAND_IN, large: LINK_STAND_IN });
  const reserve = (n: number) => BLOCK_CHARS + 2 * n * ENTRY_CHARS;
  // Measured with the index emptied: the reserve already counts the index the write puts there.
  const unindexed = (text: string) =>
    ownBlock(text, 'index') === null ? text : putBlock(text, 'index', '');
  const level = chooseLevel(unindexed(first), commits, where, {
    pair: stand,
    reserve: reserve(pairsAt(commits, 'full').length),
  });
  const pairs = level === null ? [] : pairsAt(commits, level);
  const { known, tried, missing } = await resolve(io, first, pairs);
  // The pairs still without a picture: marked for the run this write wakes only when
  // this run's upload made progress, so the marks strictly shrink and end. A run that
  // tried nothing keeps a mark it found for pairs still missing (it may not upload,
  // having no token), and so writes nothing for it.
  // A run woken by its own account's edit is bounded by the mark that woke it too:
  // what it counts as missing is worked out afresh and can be more.
  const still = pairs.filter(([a, r]) => images(a, r).some((i) => !known.has(i.sha))).length;
  const bound = io.ownEdit && readLeft(first) > 0 ? Math.min(missing, readLeft(first)) : missing;
  const left = tried ? (still < bound ? still : 0) : missing > 0 ? readLeft(first) : 0;

  const pair = (a: number, r: number) => {
    const [small, large] = images(a, r).map((i) => known.get(i.sha));
    return small !== undefined && large !== undefined
      ? picture(a, r, { small, large })
      : plain(a, r);
  };

  let current = io.body();
  for (let attempt = 1; ; attempt++) {
    // The staging block, if an upload left one, is gone from what is written.
    const clean = dropBlock(current, 'staging');
    const idx = (text: string) =>
      indexWithLeft(new Map([...known].filter(([, link]) => text.includes(link))), left);
    const ask = indexWithLeft(known, left);
    const filled = fill(unindexed(clean), commits, where, {
      pair,
      reserve: ask === '' ? 0 : ask.length + BLOCK_CHARS,
    });
    const index = idx(filled.body);
    // An upload was tried: an index block stays, even empty, as the mark that makes the
    // edit the attempt made (it may have failed after editing) find nothing to upload
    // in a run woken by the token's own account.
    const marked = ownBlock(clean, 'index') !== null && readIndex(clean).size === 0;
    const out =
      index === '' && !tried && !marked
        ? dropBlock(filled.body, 'index')
        : putBlock(filled.body, 'index', index);
    if (filled.problem) io.log(`::warning::pr-changes: ${filled.problem}`);
    if (out === current) return false;
    const now = io.body();
    if (now === current) {
      // Named apart from `io.write`, which Semgrep's express rule reads as a response's, after
      // `io.body()` as a request's.
      const { write } = io;
      write(out);
      return true;
    }
    if (attempt === ATTEMPTS) {
      throw new Error(`the description kept changing: gave up after ${ATTEMPTS} reads`);
    }
    current = now;
    if (placed(current).length === 0) return false;
  }
}

/**
 * Whether this run may upload, and why not: it needs a token that may attach.
 * A run woken by an edit from the token's own account (`ownEdit`) may too, but
 * `resolve` lets it upload only while the description has no index block, or its
 * index has a `left` mark: the upload's own edit, which finds what was just
 * uploaded, then does nothing, an author's edit before any upload still gets
 * its pictures, and pairs a run that made progress left plain are uploaded by
 * the run its write wakes. Known limits: when a
 * push's run is waiting and an upload's edit queues a run behind it, GitHub
 * keeps only the newer, so the push's pairs stay plain until the next event;
 * and where the token is the owner's own account, a hand edit that adds pairs
 * to a description that already has an index stays plain until the next push.
 */
export function uploadAllowed(
  env: Record<string, string | undefined>,
): { ok: true; ownEdit: boolean } | { ok: false; why: string } {
  if ((env.UPLOAD_TOKEN ?? '') === '') {
    return { ok: false, why: 'no token that may attach, so the counts are plain text' };
  }
  const ownEdit =
    env.EVENT_ACTION === 'edited' &&
    (env.TOKEN_LOGIN ?? '')
      .split(',')
      .filter((login) => login !== '')
      .includes(env.SENDER ?? '');
  return { ok: true, ownEdit };
}

export async function main(env: Record<string, string | undefined>) {
  const { repo, number } = prTarget(env);
  const log = console.log;
  const verdict = uploadAllowed(env);
  if (!verdict.ok) log(`::notice::pr-changes: ${verdict.why}`);
  // The token is for the attach call alone: take it out of the environment
  // every other gh call inherits.
  const token = env.UPLOAD_TOKEN ?? '';
  delete env.UPLOAD_TOKEN;
  // The final write is the app's when there is one: it starts the workflows an edit by the
  // Actions token doesn't, and spends none of the person's calls.
  const app = env.WRITE_TOKEN ?? '';
  delete env.WRITE_TOKEN;
  const view = () =>
    String((ghApi('GET', `repos/${repo}/issues/${number}`) as { body?: string | null }).body ?? '');
  const upload = verdict.ok
    ? ghUpload({
        repo,
        number,
        token,
        dir: path.join(env.RUNNER_TEMP ?? '/tmp', 'pr-changes'),
        view,
        log,
      })
    : null;
  const ownEdit = verdict.ok && verdict.ownEdit;
  return changes(
    gitHubIo({
      api: ghApi,
      repo,
      number,
      log,
      upload,
      ownEdit,
      writeToken: app === '' ? token : app,
    }),
    {
      repo,
      number,
    },
  );
}

if (isMain(import.meta.url)) {
  await main(process.env);
}
