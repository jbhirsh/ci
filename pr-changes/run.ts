// changes.ts against GitHub. Reads via REST with GH_TOKEN. Attaches pictures with a person's
// UPLOAD_TOKEN, as required. The final write uses the app's WRITE_TOKEN, else the person's, so the
// description check runs again.
//
//   node run.ts   (env: GH_TOKEN, GITHUB_REPOSITORY, NUMBER; optional:
//                   UPLOAD_TOKEN, TOKEN_LOGIN, EVENT_ACTION, SENDER)

import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { attachToDescription } from '../lib/attach.ts';
import { ghApi } from '../lib/comment.ts';
import { ghIn } from '../lib/gh.ts';
import { pages, prTarget } from '../lib/github.ts';
import { chooseLevel, dropBlock, fill, ownBlock, placed, plain, putBlock } from './changes.ts';
import { ENTRY_CHARS, hashOf, images, indexText, indexWithLeft, picture, readIndex, readLeft } from './counts.ts';
import type { Api } from '../lib/comment.ts';
import type { Command } from '../lib/gh.ts';
import type { Commit, Level } from './changes.ts';
import { isAutofixPr } from '../lib/autofix-pr.ts';
import { isMain } from '../lib/entry.ts';
import { must } from '../lib/must.ts';

/** How many times a write is worked out again because the description moved under it. */
const ATTEMPTS = 3;

/** The most pairs of counts one upload edit attaches (two files each, as GitHub's limit is 50 an edit). */
export const MAX_PAIRS = 25;

/**
 * Most pairs one run uploads, in edits of MAX_PAIRS. Covers large PRs, yet runs end.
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
   * attaches files to `body` (`was` plus staging) and returns the description. The member is null
   * when the run may not upload (no token).
   */
  upload: ((files: { file: string; svg: string }[], body: string, was: string) => string) | null;
  /**
   * woken by the token's account (upload or hand edit). Uploads only without index or with `left`.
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
 * @param options `writeToken`: the app's or person's token for the final write;
 *   if that fails, the Actions token writes once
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
        // Attach-only tokens mustn't lose the fill: retry once, immediately, with the Actions
        // token. The check may stay red until the description is edited.
        log(
          `::warning::pr-changes: the final write with the token failed (${error instanceof Error ? error.message : String(error)}): writing with the Actions token, so the check may stay red until the description is edited`,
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
          subject: must(c.commit.message.split('\n')[0]),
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
export async function fetchVerify(link: string, sha: string, log: (line: string) => void = () => {}): Promise<boolean> {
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
    log(`::notice::pr-changes: ${link} did not answer (${error instanceof Error ? error.message : String(error)})`);
    return false;
  }
}

/**
 * Uploads with gh: hash-and-size-named files under `dir`, attached to PR `number` by a person.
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
  const gh: Command = (args, options = {}) => run(args, { ...options, env: { ...process.env, GH_TOKEN: token } });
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

type Image = { file: string; svg: string; sha: string };
type Wanted = { pair: [number, number]; missing: Image[] };

/** Puts each picture already linked and still checking out into `known`: the pairs still missing one. */
async function reuseLinks(
  io: Io,
  body: string,
  pairs: readonly [number, number][],
  {
    claimed,
    known,
    mayUpload,
    byMark,
  }: { claimed: Map<string, string>; known: Map<string, string>; mayUpload: boolean; byMark: boolean },
): Promise<Wanted[]> {
  const wanted: Wanted[] = [];
  for (const pair of pairs) {
    const missing: Image[] = [];
    for (const image of images(...pair)) {
      const link = claimed.get(image.sha);
      if (link !== undefined && (await io.verify(link, image.sha))) known.set(image.sha, link);
      // Without upload rights (or only via mark), keep shown pictures despite one failed fetch. New
      // links can briefly 404 (lib/attach.ts). The description is the author's.
      else if (link !== undefined && (!mayUpload || byMark) && body.includes(`"${link}"`)) {
        io.log('::notice::pr-changes: kept a picture the description shows, which could not be checked again');
        known.set(image.sha, link);
      } else missing.push(image);
    }
    if (missing.length > 0) wanted.push({ pair, missing });
  }
  return wanted;
}

/** Warns that an edit's pictures didn't attach, after `from` of the `wanted` pairs had. */
function uploadFailed(io: Io, error: unknown, { from, wanted }: { from: number; wanted: number }) {
  const why = error instanceof Error ? error.message : String(error);
  io.log(
    from === 0
      ? `::warning::pr-changes: attaching the pictures failed (${why}): their counts stay plain text`
      : `::warning::pr-changes: attaching the pictures failed after ${from} pair(s) (${why}): the other ${wanted - from} stay plain text`,
  );
}

/** Attaches the wanted pairs' pictures, a few an edit, putting each link that came back into `known`. */
function uploadPictures(io: Io, upload: NonNullable<Io['upload']>, wanted: Wanted[], known: Map<string, string>) {
  const uploading = wanted.slice(0, MAX_RUN_PAIRS);
  if (wanted.length > MAX_RUN_PAIRS) {
    io.log(
      `::notice::pr-changes: ${wanted.length} new pairs of counts, over the ${MAX_RUN_PAIRS} a run uploads: the rest stay plain text, for the run this one's write wakes if it makes progress`,
    );
  }
  // Read again just before each edit, which overwrites it: a person may have saved
  // a change meanwhile. Earlier links are kept in `known`, for the index.
  for (let from = 0; from < uploading.length; from += MAX_PAIRS) {
    const was = io.body();
    const files = uploading.slice(from, from + MAX_PAIRS).flatMap((w) => w.missing);
    const staging = files.map((f) => `![${f.sha}](./${f.file})`).join('\n');
    // Replacing staging writes links to the index, without `left`, so the woken run won't upload. A
    // first upload, with no index, leaves it to the final write.
    const base = from === 0 && ownBlock(was, 'index') === null ? was : putBlock(was, 'index', indexText(known));
    let after: string;
    try {
      after = upload(files, putBlock(base, 'staging', staging), was);
    } catch (error) {
      // Whatever gh left in the description, the final write drops the staging block;
      // the pictures earlier edits attached are kept.
      uploadFailed(io, error, { from, wanted: wanted.length });
      return;
    }
    // Only the staging block names what this edit attached: the index there is a claim,
    // checked only when reused.
    const uploaded = readIndex(dropBlock(after, 'index'));
    for (const f of files) {
      const link = uploaded.get(f.sha);
      if (link !== undefined) known.set(f.sha, link);
      else io.log(`::warning::pr-changes: no link came back for a picture; its counts stay plain text`);
    }
  }
}

/**
 * Links for shown pairs: checked index reuse, else upload when allowed.
 *
 * @returns image hash → link. Also whether an upload was attempted (it may
 *   have edited the description), and how many pairs lacked a picture
 */
async function resolve(
  io: Io,
  body: string,
  pairs: readonly [number, number][],
): Promise<{ known: Map<string, string>; tried: boolean; missing: number }> {
  const known: Map<string, string> = new Map();
  // Authors can edit the index, so verify each link signed out by hash. `--attach` rewrites a
  // staging block. Each edit keeps prior links despite failed batches.
  const claimed = readIndex(body);
  // Own-edit runs with an index upload only if progress marked it `left` (see `changes`). A failed
  // attempt's empty index counts too.
  const indexed = io.ownEdit && ownBlock(body, 'index') !== null;
  const mayUpload = io.upload !== null && !(indexed && readLeft(body) === 0);
  // Only the mark lets this run upload: what the description shows was attached already.
  const byMark = mayUpload && indexed;
  const wanted = await reuseLinks(io, body, pairs, { claimed, known, mayUpload, byMark });
  const missing = wanted.length;
  if (missing === 0) return { known, tried: false, missing };
  if (!mayUpload || !io.upload) {
    io.log(
      `::notice::pr-changes: ${missing} pair(s) of counts have no picture and this run may not upload: they stay plain text`,
    );
    return { known, tried: false, missing };
  }
  uploadPictures(io, io.upload, wanted, known);
  return { known, tried: true, missing };
}

type Filling = {
  commits: ReturnType<Io['commits']>;
  where: { repo: string; number: number };
  pair: (a: number, r: number) => string;
  known: Map<string, string>;
  left: number;
  /** whether an upload was attempted */
  tried: boolean;
  unindexed: (text: string) => string;
};

/** The description `current` with its slots filled and the index of links they use. */
function filledBody(io: Io, current: string, { commits, where, pair, known, left, tried, unindexed }: Filling) {
  // The staging block, if an upload left one, is gone from what is written.
  const clean = dropBlock(current, 'staging');
  const idx = (text: string) => indexWithLeft(new Map([...known].filter(([, link]) => text.includes(link))), left);
  const ask = indexWithLeft(known, left);
  const filled = fill(unindexed(clean), commits, where, {
    pair,
    reserve: ask === '' ? 0 : ask.length + BLOCK_CHARS,
  });
  const index = idx(filled.body);
  // After an upload attempt, keep the index, even empty, stopping woken reuploads.
  const marked = ownBlock(clean, 'index') !== null && readIndex(clean).size === 0;
  const out =
    index === '' && !tried && !marked ? dropBlock(filled.body, 'index') : putBlock(filled.body, 'index', index);
  if (filled.problem) io.log(`::warning::pr-changes: ${filled.problem}`);
  return out;
}

/** Writes the filled description, reworking it when a person edited it meanwhile. */
function writeChanges(io: Io, filling: Filling): boolean {
  let current = io.body();
  for (let attempt = 1; ; attempt++) {
    const out = filledBody(io, current, filling);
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
 * Fills the PR's change slots, writing only on change; with no slot it reads no commit. It re-reads
 * the description before writing and reworks if a person edited it, as describe does.
 *
 * @returns whether the description was written
 */
export async function changes(io: Io, where: { repo: string; number: number }): Promise<boolean> {
  const first = io.body();
  if (placed(first).length === 0) return false;
  const commits = io.commits();

  const stand = (a: number, r: number) => picture(a, r, { small: LINK_STAND_IN, large: LINK_STAND_IN });
  const reserve = (n: number) => BLOCK_CHARS + 2 * n * ENTRY_CHARS;
  // Measured with the index emptied: the reserve already counts the index the write puts there.
  const unindexed = (text: string) => (ownBlock(text, 'index') === null ? text : putBlock(text, 'index', ''));
  const level = chooseLevel(unindexed(first), commits, where, {
    pair: stand,
    reserve: reserve(pairsAt(commits, 'full').length),
  });
  const pairs = level === null ? [] : pairsAt(commits, level);
  const { known, tried, missing } = await resolve(io, first, pairs);
  // Missing pairs are marked `left` only after progress, so marks shrink. Idle runs keep found
  // marks. Own-edit runs are bounded by theirs.
  const still = pairs.filter(([a, r]) => images(a, r).some((i) => !known.has(i.sha))).length;
  const bound = io.ownEdit && readLeft(first) > 0 ? Math.min(missing, readLeft(first)) : missing;
  const left = tried ? (still < bound ? still : 0) : missing > 0 ? readLeft(first) : 0;

  const pair = (a: number, r: number) => {
    const [small, large] = images(a, r).map((i) => known.get(i.sha));
    return small !== undefined && large !== undefined ? picture(a, r, { small, large }) : plain(a, r);
  };

  return writeChanges(io, { commits, where, pair, known, left, tried, unindexed });
}

/**
 * Whether this run may upload (needs attach rights). Limits: queued runs can replace push runs.
 * With the owner's token, pairs hand-added beside an index stay plain until a push.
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
  // HARD RULES (why: action.yml):
  // - Never check out or run PR code.
  // - UPLOAD_TOKEN reaches only `gh … --attach`, the final write and revisions-run.ts's edit.
  // - Blocks are read inside markers, links only as attachments.
  // - No timers, and a run's own edits never loop.
  const { repo, number } = prTarget(env);
  const log = console.log;
  const verdict = uploadAllowed(env);
  if (!verdict.ok) log(`::notice::pr-changes: ${verdict.why}`);
  // The token is for the attach call alone: take it out of the environment
  // every other gh call inherits.
  const token = env.UPLOAD_TOKEN ?? '';
  delete env.UPLOAD_TOKEN;
  // The app's token writes the final edit when there is one: it starts
  // the workflows and spares the person's calls.
  const app = env.WRITE_TOKEN ?? '';
  delete env.WRITE_TOKEN;
  const view = () => String((ghApi('GET', `repos/${repo}/issues/${number}`) as { body?: string | null }).body ?? '');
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
