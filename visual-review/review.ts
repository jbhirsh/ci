// One review (ci#64): a screenshot run's shots against main's, the table
// handed to the attach job and the `Visual changes` status set, for one PR
// or one mockup.
// It runs from main's code with the Actions token, checks nothing out, and
// reads the shots only as bytes from the runs' artifacts. Everything a PR's
// code wrote is checked where it's read: the manifest (visual-shots), the
// shots' paths and sizes (compare.ts), and the base commit, which must be
// on main and no older than the PR's merge base.
//
// For a PR, in order:
//   1. the run's `visual-shots` artifact, or why there is none: the
//      screenshot job failed, or took nothing (a docs-only PR);
//   2. main's shots of the base: its newest push run of the screenshot
//      workflow there, else its newest run by hand on main that is no
//      mockup (reference). A push run still running: the status waits
//      (main's run finishing starts a review of every PR waiting on it,
//      find.ts). None with shots: the status fails, saying to run the
//      workflow on main by hand, whose finish settles it too;
//   3. the comparison, its rows and its fingerprint (status.ts);
//   4. the status, on the run's head commit; on a head's first result with
//      screens, the description's Screens approved box is opened first, since
//      a tick there is the last head's (status.ts);
//   5. the hand-off to the attach job (attach.ts, ci#144), an artifact: when
//      the result differs from the one the description's record names
//      (record.ts), the pictures and the table with each picture's local
//      path, for attach to upload in one BOT_PR_TOKEN edit of the
//      description; when it's the same, the table re-rendered from the
//      record's links, for attach to place with the Actions token alone, so
//      a slot added later fills with no new upload. A PR whose table came
//      from an upload comment (before ci#144) has no record: its newest
//      genuine comment stands in for it, and attach hides it;
//   6. for Dependabot's npm bump, enable.ts, which turns auto-merge on only
//      after "No visual changes", with BOT_PR_TOKEN: GitHub then names the
//      owner as having turned it on, which status.ts never reads as an
//      acceptance on a bot's PR.
// A mockup does 1 to 3 and 5 on its issue, and sets no status.
//
// The result shown before, which keeps a result's first-shown time across heads, comes
// from the Actions token's own `Visual changes` statuses on the PR's heads
// (earlierResult), never from the description or a comment, which the PR
// can edit.

import { gifKey, gifRefs } from './before-after/gifs.ts';
import type { GifRef } from './before-after/gifs.ts';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { newest, pages, statusFrom } from '../lib/github.ts';
import { isPrRun } from '../lib/pr-run.ts';
import type { TitledRun } from '../lib/pr-run.ts';
import { parseUpload } from '../describe/describe.ts';
import { MergeTokenError } from '../dependabot-merge/enable.ts';
import { parseManifest, MANIFEST } from '../visual-shots/shots.ts';
import type { Manifest } from '../visual-shots/shots.ts';
import { compareShots, tallShots } from './compare.ts';
import { BOT, assetLink, parsePage, parseRecord } from './record.ts';
import { CONTEXT, approvalOf, fingerprint, readMark, shownAt, status, tickedBoxes, unticked } from './status.ts';
import {
  PAGE_MARK,
  UPLOAD_LIMIT,
  allPictures,
  isMinor,
  phoneless,
  keyOf,
  leftOut,
  lines,
  pageLine,
  pick,
  renderTable,
  screenOf,
  summary,
} from './table.ts';
import { screenTitles } from './before-after/model.ts';
import { crop, enlarge, outlined, sideBySide } from './zoom.ts';
import { MAX_CHARS } from '../lib/comment.ts';
import { prCoverage } from '../visual-coverage/pr.ts';
import type { Settings } from './settings.ts';
import type { Pull, Result } from './status.ts';
import type { Comment } from '../describe/describe.ts';
import type { Line, Picture } from './table.ts';
import type { Change } from './compare.ts';
import type { Image, Pixels } from '../lib/pixels.ts';
import type { Look } from './zoom.ts';
import type { Api } from '../lib/comment.ts';
import type { Record as RecordLine } from './record.ts';

export { BOT };

/** What a review needs from GitHub and the runner. */
export type Io = {
  /** owner/name */
  repo: string;
  /** the default branch */
  main: string;
  /** the Actions token's REST API */
  api: Api;
  graphql: (query: string, variables: Record<string, unknown>) => unknown;
  /**
   * downloads a run's visual-shots artifact into `dir`: 'none' when the run has none, 'expired'
   * when it's gone; any other failure throws, never passing for "no shots"
   */
  artifact: (runId: number, dir: string) => 'ok' | 'none' | 'expired';
  /** writes what the attach job reads: the hand-off and the pictures */
  handoff: (handoff: Handoff, files: { name: string; bytes: Buffer }[]) => void;
  /** BOT_PR_TOKEN's account, whose upload comments (before ci#144) count */
  uploader: string;
  /** enable.ts, for one PR */
  enable: (number: number) => string;
  /** asks for the before-and-after page, built once the review is done; none where it can't be uploaded */
  page?: (request: PageRequest) => void;
  pixels: Pixels;
  /** epoch seconds */
  now: () => number;
  log: (line: string) => void;
};

/** What the before-and-after page is made from (before-after/publish.ts). */
export type PageRequest = {
  kind: Target['kind'];
  number: number;
  run: number;
  rows: Line[];
  /** the GIFs the description shows */
  gifs: GifRef[];
  /** main's shots, and the PR's */
  before: string;
  after: string;
  /** more pictures than the table holds, and the run that has them all */
  over: boolean;
  runUrl: string;
};

/** One review to do: a PR's or a mockup's screenshot run. */
export type Target = { kind: 'pr' | 'issue'; number: number; run: number };

/** What the review hands the attach job (attach.ts), as `attach.json` beside the pictures. */
export type Handoff = {
  version: 1;
  kind: 'pr' | 'issue';
  number: number;
  /** the run's head, which a PR's must still be */
  head: string;
  /** the screenshot run */
  run: number;
  record: Omit<RecordLine, 'assets'>;
  /** the finished section; with pictures, each referenced by its local path (`src="./01.png"`) */
  section: string;
  /** the files to upload, in pick's order */
  pictures: string[];
  /** with no pictures, the record's attachment ids */
  assets: string[];
  /** the upload comments (node ids) attach hides */
  legacy: string[];
};

/**
 * The shape of an upload's section. It goes up whenever the section's form
 * changes (table.ts, describe/describe.ts), so a PR whose last upload is
 * the old form gets one new upload in the new form, though its pictures
 * didn't change: the fingerprint alone would leave it as it was. 4: the
 * pictures in the description, no upload comment (ci#144). 5: a screen's
 * dark phone and desktop up front, its other views folded (ci#225). 6: pictures
 * shown at a width that fits the screen's real size, not one width for all. 7: a
 * screen's new views in one row of top-aligned cells.
 */
export const UPLOAD_FORMAT = 7;

/**
 * Whether `to` is `from` or comes after it on the history GitHub compares.
 */
function reaches(io: Io, from: string, to: string) {
  const c = io.api('GET', `repos/${io.repo}/compare/${from}...${to}`) as { status?: string };
  return c.status === 'identical' || c.status === 'ahead';
}

/**
 * The finished screenshots of a branch's tip that is not on main, downloaded
 * into a folder under `dir`: the reference for a PR stacked on that branch
 * (its base is another PR's branch), so its table shows only what the PR
 * itself changed, against the work below it. They come from the newest
 * run of the screenshot workflow for a PR on the tip (lib/pr-run.ts). 'waiting' while
 * that run is still going, 'missing' when it has none to read (the PR below
 * has no run on this tip, or its shots expired).
 *
 * @param io
 * @param s
 * @param base the branch tip the PR's shots were built on
 * @param dir
 */
export function stackedReference(
  io: Io,
  s: Settings,
  base: string,
  dir: string,
): { ready: string } | 'waiting' | 'missing' {
  const run = newest(
    (
      io.api('GET', `repos/${io.repo}/actions/workflows/${s.workflow}/runs?head_sha=${base}&per_page=20`) as {
        workflow_runs?: ({ id: number; status: string } & TitledRun)[];
      }
    ).workflow_runs?.filter(isPrRun) ?? [],
  );
  if (run?.status !== 'completed') return run ? 'waiting' : 'missing';
  const into = mkdtempSync(path.join(dir, 'run-'));
  return io.artifact(run.id, into) === 'ok' ? { ready: into } : 'missing';
}

/**
 * Checks the base a PR's run says it was built on: on main, and no older
 * than the PR's merge base. Throws otherwise.
 *
 * @param io
 * @param base
 * @param head the PR's head, null for a mockup
 */
export function checkBase(io: Io, base: string, head: string | null) {
  if (!reaches(io, base, io.main)) {
    throw new Error(`the shots' base ${base.slice(0, 7)} isn't on ${io.main}`);
  }
  if (head === null) return;
  const c = io.api('GET', `repos/${io.repo}/compare/${io.main}...${head}`) as {
    merge_base_commit?: { sha?: string };
  };
  const mergeBase = c.merge_base_commit?.sha;
  if (!mergeBase || !reaches(io, mergeBase, base)) {
    throw new Error(`the shots' base ${base.slice(0, 7)} is older than the PR's merge base`);
  }
}

/**
 * Main's shots of the base, downloaded into a folder under `dir`, or why
 * not. They come from main's newest push run of the screenshot workflow on
 * the base, else from its newest successful run by hand on main whose shots
 * are no mockup's: a commit that started no push run (one merged with the
 * Actions token, as Dependabot's can be) gets its shots from a run started
 * by hand. A mockup's shots carry its issue in their manifest
 * (visual-shots/shots.ts), the one thing that tells a mockup's run from
 * main's, since the REST run gives no dispatch inputs: they're never main's.
 * Only a push run still running is waited for: a run by hand is known to be
 * main's only once its shots are in, and its finish settles the PRs that
 * failed for want of them (find.ts).
 *
 * A push run's conclusion isn't read, as before: its shots go up only once
 * its tests pass (the job's last step), and a later job, such as the
 * reports, can fail the run without touching them, so requiring success
 * would drop good references from every app. A run by hand is a new source,
 * held to the stricter rule: only a successful one, which also leaves out
 * one cancelled after its upload. Its manifest must name the dispatch event
 * and say outright that it's no mockup's (a `mockupIssue` of null), and
 * be of the base itself, since a run by hand takes main's head.
 */
export function reference(io: Io, s: Settings, base: string, dir: string): { ready: string } | 'waiting' | 'missing' {
  const runs = (event: string, rest: string) =>
    (
      io.api(
        'GET',
        `repos/${io.repo}/actions/workflows/${s.workflow}/runs?event=${event}&branch=${encodeURIComponent(io.main)}&head_sha=${base}&${rest}`,
      ) as { workflow_runs?: { id: number; status: string }[] }
    ).workflow_runs ?? [];
  const fresh = () => mkdtempSync(path.join(dir, 'run-'));
  const push = newest(runs('push', 'per_page=10'));
  if (push?.status === 'completed') {
    const into = fresh();
    if (io.artifact(push.id, into) === 'ok') return { ready: into };
  }
  const byHand = runs('workflow_dispatch', 'status=success&per_page=20').toSorted((a, b) => b.id - a.id);
  for (const run of byHand) {
    const into = fresh();
    if (io.artifact(run.id, into) !== 'ok') continue;
    let m: Manifest;
    try {
      const raw: unknown = JSON.parse(readFileSync(path.join(into, MANIFEST), 'utf8'));
      // parseManifest reads a missing issue as none: main's shots need it said.
      // (`in` on a non-object throws, which the catch below passes over as well.)
      if (!('mockupIssue' in (raw as object))) {
        throw new Error(`${MANIFEST} doesn't say whether it's a mockup's`);
      }
      m = parseManifest(raw);
    } catch (error) {
      // One run's unreadable shots are passed over, never failing every PR
      // built on the commit.
      io.log(
        `::warning::run ${run.id}: its shots' manifest couldn't be read (${(error as Error).message}): not main's shots`,
      );
      continue;
    }
    if (m.event === 'workflow_dispatch' && m.mockupIssue === null && m.sha === base) {
      return { ready: into };
    }
  }
  // No push run at all ([skip ci], a merge with the Actions token, or a
  // workflow that didn't run) and none by hand: nothing will finish to
  // settle it, so it's missing, not waiting.
  return push && push.status !== 'completed' ? 'waiting' : 'missing';
}

/** A PR as GraphQL gives it here. */
export type PullData = {
  author: { login: string; __typename: string } | null;
  headRefName: string;
  body: string;
  autoMergeRequest: { enabledAt: string } | null;
};

/**
 * The PR, as the status rule reads it.
 */
function pullFacts(io: Io, number: number) {
  const [owner, name] = io.repo.split('/');
  const data = io.graphql(
    `query($owner: String!, $name: String!, $number: Int!) {
        repository(owner: $owner, name: $name) {
          pullRequest(number: $number) {
            author { login __typename } headRefName body
            autoMergeRequest { enabledAt }
          }
        }
      }`,
    { owner, name, number },
  ) as { repository: { pullRequest: PullData } };
  const pr = data.repository.pullRequest;
  return {
    pull: {
      bot: pr.author?.__typename === 'Bot' || pr.headRefName.startsWith('bot/'),
      autoMerge: pr.autoMergeRequest !== null,
      approval: approvalOf(pr.body),
    } satisfies Pull,
    body: pr.body,
    headRefName: pr.headRefName,
  };
}

/**
 * The upload comments that count (before ci#144), newest last.
 */
function uploads(io: Io, number: number) {
  return pages(io.api, `repos/${io.repo}/issues/${number}/comments`).flatMap((c) => {
    const upload = parseUpload(c as Comment, io.uploader);
    return upload && upload.bot === BOT ? [upload] : [];
  });
}

/**
 * The `Visual changes` status on a commit, or null: only the Actions
 * token's, since a PR's own workflow could post one under that name.
 */
function statusOn(io: Io, sha: string) {
  return statusFrom(io.api, io.repo, sha, CONTEXT);
}

/** How many of a PR's commits, and of the heads its force-pushes made and replaced, earlierResult looks at, at most, each. */
export const HEADS_LOOKED_AT = 30;

/** A force-push, as GraphQL gives it here. */
export type ForcePush = {
  beforeCommit?: { oid: string } | null;
  afterCommit?: { oid: string } | null;
};

/**
 * The heads a PR's force-pushes replaced and made, newest first, from
 * GraphQL: the REST timeline names only the head a force-push made, and the
 * one it replaced is where a result's mark sits after a rebase.
 */
function forcePushedHeads(io: Io, number: number): string[] {
  const [owner, name] = io.repo.split('/');
  const data = io.graphql(
    `query($owner: String!, $name: String!, $number: Int!, $last: Int!) {
        repository(owner: $owner, name: $name) {
          pullRequest(number: $number) {
            timelineItems(last: $last, itemTypes: [HEAD_REF_FORCE_PUSHED_EVENT]) {
              nodes { ... on HeadRefForcePushedEvent { beforeCommit { oid } afterCommit { oid } } }
            }
          }
        }
      }`,
    { owner, name, number, last: HEADS_LOOKED_AT },
  ) as { repository: { pullRequest: { timelineItems: { nodes: ForcePush[] } } } };
  return data.repository.pullRequest.timelineItems.nodes
    .toReversed()
    .flatMap((n) => [n.afterCommit?.oid, n.beforeCommit?.oid])
    .filter((sha) => typeof sha === 'string');
}

/**
 * The description of the result the PR shows, or showed last: the Actions
 * token's `Visual changes` on `head`, then on the PR's earlier heads, newest
 * first (its commits, then the heads its force-pushes made and replaced, so
 * a rebase keeps its mark), from the first that holds a result: a mark,
 * or a success with none ("No visual changes"), so a result that went away
 * and came back is shown afresh. A pending or a failed status is no result,
 * and the walk passes it. At most HEADS_LOOKED_AT commits (of the 250
 * oldest, all the REST API lists) and as many force-pushes. A commit that
 * is also another PR's head counts too (a PR stacked on another): its mark
 * carries over only to the same fingerprint, the same pictures that PR
 * already showed.
 */
export function earlierResult(io: Io, number: number, head: string) {
  const commits = (pages(io.api, `repos/${io.repo}/pulls/${number}/commits`) as { sha: string }[])
    .map((c) => c.sha)
    .reverse()
    .filter((sha) => sha !== head)
    .slice(0, HEADS_LOOKED_AT);
  const heads = [...new Set([head, ...commits, ...forcePushedHeads(io, number)])];
  for (const sha of heads) {
    const found = statusOn(io, sha);
    if (found && (readMark(found.description) || found.state === 'success')) {
      return found.description;
    }
  }
  return null;
}

/**
 * How many screens `all` has that `shown` doesn't.
 */
const dropped = (all: readonly Line[], shown: readonly Line[]) => {
  const count = (rows: readonly Line[]) => new Set(rows.map(screenOf)).size;
  return count(all) - count(shown);
};

/**
 * What decides how a result is laid out, besides its pictures: the share
 * that makes a change minor and which changes are. A `minor` setting changed
 * in an app's config re-uploads the open PRs once. Over the upload limit,
 * also which pictures were picked, as rank's order (ci#209) or a renamed
 * column changes them under the same fingerprint: the record's links would
 * otherwise land on other pictures. Under the limit it's what it was before.
 */
const layoutOf = (rows: readonly Line[], minor: number, pictures: readonly Picture[], needed: number) => {
  const over = needed > UPLOAD_LIMIT;
  return createHash('sha256')
    .update(
      `${minor}\n${rows.map((r) => `${r.change.file} ${isMinor(r) ? 'minor' : 'big'}`).join('\n')}${
        over ? `\npicked\n${pictures.map(keyOf).join('\n')}` : ''
      }`,
    )
    .digest('hex')
    .slice(0, 8);
};

/**
 * The section's local path for a picture, which the attach job swaps for
 * its link once it has uploaded it.
 */
export function pictureFile(i: number) {
  return `${String(i + 1).padStart(2, '0')}.png`;
}

/** An attachment's id, as long as GitHub's are (a UUID). */
const SAMPLE_ID = '00000000-0000-0000-0000-000000000000';

/**
 * How much longer a section with `count` pictures grows once attach has
 * uploaded them: each local path (`./01.png`) becomes a link, and the record
 * line gains each picture's id and a comma.
 */
export function growth(section: string, count: number) {
  let n = count * (SAMPLE_ID.length + 1);
  for (let i = 0; i < count; i++) {
    const local = `./${pictureFile(i)}`;
    n += (section.split(`"${local}"`).length - 1) * (assetLink(SAMPLE_ID).length - local.length);
  }
  return n;
}

/**
 * The pictures' bytes, in pick's order.
 */
function pictureBytes(
  io: Io,
  { pictures, changes, before, after }: { pictures: Picture[]; changes: Change[]; before: string; after: string },
) {
  const byFile = new Map(changes.map((c) => [c.file, c]));
  /** A shot's pixels. */
  const image = (root: string, file: string) => io.pixels.read(readFileSync(path.join(root, file)));
  const png = (img: Image) => io.pixels.write(img);
  /**
   * The bytes of one picture: a shot as it is, pixelmatch's diff, or a
   * picture made from them (zoom.ts).
   */
  const bytes = (p: Picture, change: Change) => {
    const look = change.look;
    if (p.side === 'diff') return change.diff as Buffer;
    if (p.side === 'before' || p.side === 'after') {
      return readFileSync(path.join(p.side === 'before' ? before : after, p.file));
    }
    const l = look as Look;
    if (p.side === 'where') return png(outlined(image(after, p.file), l.places));
    // One picture of the three patches, side by side: the changed place in
    // main's shot, the PR's, and pixelmatch's diff, each enlarged alike.
    const patch = (img: Image) => enlarge(crop(img, l.zoom), l.scale);
    return png(
      sideBySide([
        patch(image(before, p.file)),
        patch(image(after, p.file)),
        patch(io.pixels.read(change.diff as Buffer)),
      ]),
    );
  };
  return pictures.map((p, i) => ({
    name: pictureFile(i),
    bytes: bytes(p, byFile.get(p.file) as Change),
  }));
}

/**
 * The finished section for `links`, each picture's link by keyOf. GitHub
 * refuses a description over 65,536 characters, and the section goes in
 * beside the rest of it: a table over MAX_CHARS less 20,000 characters (room for the description around it), less `slack`, drops
 * its last (smallest) screens and says how many. A screen already left out
 * for pictures (`left`) is never dropped too, so it's counted once.
 *
 * @param io
 * @param input slack: how much longer the section will grow once written (its
 *   local paths swapped for links)
 */
function render(
  io: Io,
  {
    rows,
    links,
    base,
    onto,
    minor,
    slack,
    left,
    needed,
    run,
    page,
    names,
  }: {
    rows: Line[];
    links: Map<string, string>;
    base: string;
    onto: string;
    minor: number;
    slack: (section: string) => number;
    left: readonly string[];
    needed: number;
    /** the screenshot run, which holds every picture */
    run: number;
    /** whether to leave room for the before-and-after page's link */
    page: boolean;
    /** each screen's name for a reader, by screenOf */
    names: ReadonlyMap<string, string>;
  },
) {
  const screen = screenOf;
  let shown = rows;
  let section: string;
  for (;;) {
    section =
      shown.length === 0
        ? summary({ count: 0, base, onto, repo: io.repo })
        : renderTable({
            rows: shown,
            links,
            base,
            onto,
            repo: io.repo,
            minor,
            omitted: dropped(rows, shown),
            left,
            needed,
            runUrl: `https://github.com/${io.repo}/actions/runs/${run}`,
            page,
            names,
          });
    const droppable = shown.filter((r) => !left.includes(screen(r)));
    if (section.length + slack(section) <= MAX_CHARS - 20_000 || droppable.length <= 1) break;
    const last = screen(droppable[droppable.length - 1]);
    shown = shown.filter((r) => screen(r) !== last);
  }
  return section;
}

/**
 * Opens the description's Screens approved box again, for a head the owner
 * hasn't looked at. Read again right before the write, and only while the PR
 * is still at `head`: a tick made since is the owner's, on this head.
 */
function untick(io: Io, number: number, head: string) {
  const pr = io.api('GET', `repos/${io.repo}/pulls/${number}`) as {
    head: { sha: string };
    body?: string | null;
  };
  if (pr.head.sha !== head) return;
  const body = pr.body ?? '';
  const open = unticked(body);
  if (open === body) return;
  io.api('PATCH', `repos/${io.repo}/pulls/${number}`, { body: open });
  io.log(`visual-review: #${number} has a new head: its Screens approved box is open again`);
}

/**
 * Does one review. Returns the PR's or issue's number, or null when there
 * was nothing to do.
 */
export function review(target: Target, { s, io }: { s: Settings; io: Io }): number | null {
  const run = io.api('GET', `repos/${io.repo}/actions/runs/${target.run}`) as {
    id: number;
    head_sha: string;
    conclusion: string | null;
  };
  const mine = mkdtempSync(path.join(tmpdir(), 'shots-'));
  const got = io.artifact(run.id, mine);
  const manifest = got === 'ok' ? parseManifest(JSON.parse(readFileSync(path.join(mine, MANIFEST), 'utf8'))) : null;
  if (manifest && manifest.sha !== run.head_sha) {
    throw new Error(`the shots say they're of ${manifest.sha.slice(0, 7)}, not the run's commit`);
  }

  const number = target.number;
  let body: string;
  if (target.kind === 'issue') {
    if (!manifest?.mockupIssue) {
      io.log('visual-review: a run by hand that is no mockup: nothing to do');
      return null;
    }
    // find read the number from the same manifest; read here, it's checked.
    if (manifest.mockupIssue !== number) {
      throw new Error(`the mockup's shots are for #${manifest.mockupIssue}, not #${number}`);
    }
    const issue = io.api('GET', `repos/${io.repo}/issues/${number}`) as {
      state?: string;
      pull_request?: unknown;
      body?: string | null;
    };
    if (issue.state !== 'open' || issue.pull_request) {
      throw new Error(`mockup_issue #${number} isn't an open issue in ${io.repo}`);
    }
    body = issue.body ?? '';
  } else {
    // A run for a head the PR has moved on from posts nothing: that head's
    // own run follows.
    const pr = io.api('GET', `repos/${io.repo}/pulls/${number}`) as {
      head: { sha: string };
      body?: string | null;
    };
    if (pr.head.sha !== run.head_sha) {
      io.log(`visual-review: #${number} has moved on from ${run.head_sha.slice(0, 7)}`);
      return number;
    }
    body = pr.body ?? '';
  }

  const base = manifest?.base ?? '';
  // A PR stacked on another PR's branch was built on that branch's tip, which
  // main has no shots of: its reference is that branch's own finished shots.
  const stacked = manifest !== null && target.kind === 'pr' && !reaches(io, base, io.main);
  const onto = stacked ? 'the branch below it' : 'main';
  const theirs = mkdtempSync(path.join(tmpdir(), 'main-'));
  const assess = (): {
    result: Result;
    compared: { rows: Line[]; changes: Change[]; before: string } | null;
  } => {
    if (!manifest) {
      // No shots is a pass only from a run that succeeded; an expired
      // artifact, or a run that failed or was cancelled, isn't one.
      if (got === 'none' && run.conclusion === 'success') {
        return { result: { kind: 'no-shots' }, compared: null };
      }
      return { result: { kind: 'job-failed', job: s.job }, compared: null };
    }
    const ref = stacked ? stackedReference(io, s, base, theirs) : reference(io, s, base, theirs);
    if (ref === 'waiting') return { result: { kind: 'waiting', base }, compared: null };
    if (ref === 'missing') {
      return {
        result: { kind: 'no-reference', base, workflow: s.workflow },
        compared: null,
      };
    }
    const changes = compareShots({
      before: ref.ready,
      after: mine,
      ratio: s.ratio,
      minor: s.minor,
      pixels: io.pixels,
    });
    const rows = lines(changes, s.columns);
    const tall = tallShots(changes);
    const noPhone = phoneless(rows, s.columns);
    return {
      result: {
        kind: 'compared',
        screens: new Set(rows.map(screenOf)).size,
        fingerprint: fingerprint(changes.map((c) => ({ name: c.file, after: c.after }))),
        ...(tall.length ? { tall } : {}),
        ...(noPhone.length ? { noPhone } : {}),
      },
      compared: { rows, changes, before: ref.ready },
    };
  };
  if (manifest && !stacked) checkBase(io, base, target.kind === 'pr' ? run.head_sha : null);
  let { result, compared } = assess();

  // What the description shows now: its record, or, on a PR whose table
  // came from an upload comment, that comment.
  const record = parseRecord(body);
  const legacy = record ? [] : uploads(io, number);
  // A table is wanted but can't be made: main has no shots of the base, or this
  // run failed. The description would otherwise keep the "Waiting for
  // screenshots" note (waiting.ts) for ever, saying the run is still going: the
  // note says what happened instead, keeping the record so the next review that
  // can compare still reuses its pictures. Only a PR whose description already
  // has a visual-review block has a stale note to replace.
  const unsettled = (r: Result, base: string) => {
    if (!record || record.sha === run.head_sha) return;
    const sha = run.head_sha.slice(0, 7);
    const why =
      r.kind === 'no-reference'
        ? `${onto} has no screenshots of \`${base.slice(0, 7)}\` to compare with. ${stacked ? 'Push the PR below it, or update this branch' : `Run \`${s.workflow}\` by hand on main, or update this branch`}; the table appears when the review runs again.`
        : r.kind === 'job-failed'
          ? `the screenshot run \`${s.job}\` failed. The table appears once a run on this head passes.`
          : r.kind === 'waiting'
            ? `waiting for ${stacked ? "the branch below's" : "main's"} screenshots of \`${base.slice(0, 7)}\`. The table appears when they exist.`
            : '';
    if (!why) return;
    const { assets, ...kept } = record;
    io.handoff(
      {
        version: 1,
        kind: 'pr',
        number,
        head: run.head_sha,
        run: target.run,
        record: { ...kept, sha: run.head_sha, run: Math.max(kept.run, target.run) },
        section: `⚠️ **No table for \`${sha}\`:** ${why}`,
        pictures: [],
        assets,
        legacy: [],
      },
      [],
    );
  };
  const publish = () => {
    if (result.kind !== 'compared' && target.kind === 'pr') {
      unsettled(result, base);
      return;
    }
    if (result.kind !== 'compared' || !compared || !manifest) return;
    const { rows, changes, before: mainShots } = compared;
    const pictures = pick(rows);
    const needed = allPictures(rows).length;
    const layout = layoutOf(rows, s.minor, pictures, needed);
    const names = screenTitles(rows, [mainShots, mine]);
    const left = leftOut(rows, pictures);
    // the page is asked for only where one can be uploaded and there is a screen to show
    const ask = rows.length > 0 ? io.page : undefined;
    const hand = (
      rest: Omit<Handoff, 'version' | 'kind' | 'number' | 'head' | 'run'>,
      files: { name: string; bytes: Buffer }[] = [],
    ) => io.handoff({ version: 1, kind: target.kind, number, head: run.head_sha, run: target.run, ...rest }, files);
    const request: PageRequest = {
      kind: target.kind,
      number,
      run: target.run,
      rows,
      gifs: gifRefs(body),
      before: mainShots,
      after: mine,
      over: needed > UPLOAD_LIMIT,
      runUrl: `https://github.com/${io.repo}/actions/runs/${target.run}`,
    };
    // The record's page stands until GitHub deletes it: the same result needs no new one.
    const today = new Date(io.now() * 1000).toISOString().slice(0, 10);
    // and only while it holds the GIFs the description shows now
    const page = record?.page ? parsePage(record.page) : null;
    const kept = page && page.until > today && (page.gifs ?? '') === gifKey(request.gifs) ? page : null;
    // The same result as the record's: the same pictures on a new head
    // ("Update branch") upload nothing. The table is rendered again from
    // the record's links, for a slot added since.
    if (
      record &&
      record.fingerprint === result.fingerprint &&
      record.format === UPLOAD_FORMAT &&
      record.layout === layout &&
      record.assets.length === pictures.length
    ) {
      const links = new Map(pictures.map((p, i) => [keyOf(p), assetLink(record.assets[i])]));
      const { assets, ...rest } = record;
      delete rest.page;
      const section = render(io, {
        rows,
        links,
        base,
        onto,
        minor: s.minor,
        // Sized as the upload was, its record's ids counted alike.
        slack: () => assets.length * (SAMPLE_ID.length + 1),
        left,
        needed,
        run: target.run,
        page: ask !== undefined || kept !== null,
        names,
      });
      hand({
        // A newer mockup run keeps the table: an older one never overwrites it.
        record: { ...rest, run: Math.max(rest.run, target.run), ...(kept ? { page: record.page } : {}) },
        section: kept ? section.replaceAll(PAGE_MARK, () => pageLine(io.repo, kept)) : section,
        pictures: [],
        assets,
        legacy: [],
      });
      if (!kept) ask?.(request);
      return;
    }
    if (result.screens === 0 && !record && legacy.length === 0) return;
    const files = pictureBytes(io, { pictures, changes, before: mainShots, after: mine });
    const links = new Map(pictures.map((p, i) => [keyOf(p), `./${files[i].name}`]));
    hand(
      {
        record: {
          sha: run.head_sha,
          fingerprint: result.fingerprint,
          format: UPLOAD_FORMAT,
          layout,
          run: target.run,
        },
        section: render(io, {
          rows,
          links,
          base,
          onto,
          minor: s.minor,
          slack: (section) => growth(section, files.length),
          left,
          needed,
          run: target.run,
          page: ask !== undefined,
          names,
        }),
        pictures: files.map((f) => f.name),
        assets: [],
        legacy: legacy.map((u) => u.nodeId),
      },
      files,
    );
    ask?.(request);
  };

  if (target.kind === 'issue') {
    publish();
    io.log(`visual-review: mockup on #${number}: ${result.kind}`);
    return number;
  }

  const facts = pullFacts(io, number);
  const before = earlierResult(io, number, run.head_sha);
  // Whether this head already has a result with screens in it: the first one
  // is the first look at the head, so a tick the description holds is the
  // last head's, never this one's.
  const looked = readMark(statusOn(io, run.head_sha)?.description) !== null;
  // What the coverage check asks of the PR (a feature without a GIF, new
  // exceptions to the crawl): read once a screen comparison exists, since its
  // new screens come from the shots; a bot's PR has no owner boxes to tick.
  const coverage = (text: string) =>
    facts.pull.bot || result.kind !== 'compared'
      ? undefined
      : prCoverage({
          api: io.api,
          repo: io.repo,
          number,
          head: run.head_sha,
          base,
          body: text,
          mine,
          before: compared?.before ?? null,
        });
  const stale = () =>
    !facts.pull.bot &&
    !looked &&
    tickedBoxes(facts.body) > 0 &&
    ((result.kind === 'compared' && result.screens > 0) || coverage(facts.body) !== undefined);
  const postStatus = () => {
    const shown = result.kind === 'compared' ? shownAt(result.fingerprint, before, io.now()) : io.now();
    // Opened before the status that marks the head as looked at is posted, so a
    // failed edit leaves the head unmarked and its next run opens the box again.
    const old = stale();
    if (old) untick(io, number, run.head_sha);
    const text = old ? unticked(facts.body) : facts.body;
    const cov = coverage(text);
    const st = status({
      result,
      pull: {
        ...facts.pull,
        ...(old ? { approval: 'open' as const } : {}),
        ...(cov ? { coverage: cov } : {}),
      },
      shown,
    });
    io.api('POST', `repos/${io.repo}/statuses/${run.head_sha}`, {
      state: st.state,
      context: CONTEXT,
      description: st.description,
    });
    io.log(`visual-review: #${number} ${st.state}: ${st.description}`);
  };
  postStatus();
  // Main's run may have finished between reading it and posting "waiting",
  // and its own review would then have found nothing waiting: look once more.
  if (result.kind === 'waiting') {
    ({ result, compared } = assess());
    if (result.kind !== 'waiting') postStatus();
  }
  publish();
  if (facts.headRefName.startsWith('dependabot/npm_and_yarn/')) {
    try {
      io.log(io.enable(number));
    } catch (error) {
      // Auto-merge is a convenience: its status is posted, and autofix
      // tries enable.ts again when the PR's next check completes. A refused
      // BOT_PR_TOKEN is an error the owner fixes, so it says so as one; the
      // job still succeeds, as its hand-off to attach rides on that.
      const level = error instanceof MergeTokenError ? 'error' : 'warning';
      io.log(`::${level}::couldn't turn auto-merge on: ${(error as Error).message}`);
    }
  }
  return number;
}
