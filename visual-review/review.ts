// One review (ci#64) of a PR or mockup: shots against main's, the attach job's table and
// `PR / Visual changes` status. It runs main's code with the Actions token, checking nothing out. Shots
// are only artifact bytes. PR-written data is checked where read.

import { gifKey, gifRefs } from './before-after/gifs.ts';
import type { GifRef } from './before-after/gifs.ts';
import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { newest, pages } from '../lib/github.ts';
import { fromSource } from '../lib/status-source.ts';
import { names, runHolds, verdictOn } from './verdict.ts';
import { isPrRun } from '../lib/pr-run.ts';
import type { TitledRun } from '../lib/pr-run.ts';
import { parseUpload } from '../describe/describe.ts';
import { MergeTokenError } from '../dependabot-merge/enable.ts';
import { parseManifest, MANIFEST } from '../visual-shots/shots.ts';
import type { Manifest } from '../visual-shots/shots.ts';
import { sameAs } from '../visual-shots/same-as.ts';
import { compareShots, tallShots } from './compare.ts';
import { BOT, assetLink, parsePage, parseRecord, slotKey } from './record.ts';
import { sameChange } from './rebase.ts';
import {
  CONTEXT,
  approvalOf,
  approvedSame,
  fingerprint,
  readMark,
  shownAt,
  status,
  tickStatus,
  unmarked,
  tickedBoxes,
  unticked,
} from './status.ts';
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
import { prAsks } from '../visual-coverage/pr.ts';
import { coverageGate, exceptionsBoxOf } from '../visual-coverage/gate.ts';
import { syncBoxes } from '../lib/owner-box.ts';
import type { WantedBox } from '../lib/owner-box.ts';
import type { Settings } from './settings.ts';
import type { Pull, Result, Status } from './status.ts';
import type { Comment } from '../describe/describe.ts';
import type { Line, Picture } from './table.ts';
import type { Change } from './compare.ts';
import type { Image, Pixels } from '../lib/pixels.ts';
import type { Look } from './zoom.ts';
import type { Api } from '../lib/comment.ts';
import type { Record as RecordLine } from './record.ts';
import { must } from '../lib/must.ts';

export { BOT };

/** What a review needs from GitHub and the runner. */
export type Io = {
  /** owner/name */
  repo: string;
  /** the default branch */
  main: string;
  /** the Actions token's REST API */
  api: Api;
  /** the app the rule takes `PR / Visual changes` from, when not Actions (lib/status-source.ts) */
  statusApp?: () => number | undefined;
  /** whether the rule still requires the old name (verdict.ts); unknown posts it */
  oldName?: () => boolean;
  /** that app's token, to post with */
  appToken?: string;
  /** the event ticked a box, or a description run finished (run.ts) */
  ticked?: boolean;
  graphql: (query: string, variables: Record<string, string | number | boolean>) => unknown;
  /**
   * downloads a run's visual-shots artifact into `dir`: 'none' if none, 'expired' if gone. Other
   * failures throw, never passing for "no shots"
   */
  artifact: (runId: number, dir: string) => 'ok' | 'none' | 'expired';
  /** writes what the attach job reads: the hand-off and the pictures */
  handoff: (handoff: Handoff, files: { name: string; bytes: Buffer }[]) => void;
  /** BOT_PR_TOKEN's account, whose upload comments (before ci#144) count */
  uploader: string;
  /**
   * enable.ts, for one PR. Dependabot's npm bumps get auto-merge (BOT_PR_TOKEN) only after "No
   * visual changes". status.ts never reads that as acceptance.
   */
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
 * Upload form version: bump on form changes (table.ts, describe.ts). 4: pictures in description
 * (ci#144). 5: views folded (ci#225). 6: widths fit screens. 7: new views in one row.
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
 * The tip a stacked PR's shots are built on. GitHub tests a stack's PR on the test merge of the one
 * below. No run is named for that merge: the shots are its second parent's.
 */
function tipOf(io: Io, base: string) {
  const c = io.api('GET', `repos/${io.repo}/git/commits/${base}`) as { message: string; parents: { sha: string }[] };
  const [onto, head] = c.parents;
  // GitHub's own words for a test merge. A merge someone made in the branch is its tip.
  return onto && head && c.message === `Merge ${head.sha} into ${onto.sha}` ? head.sha : base;
}

/** The shots to compare with, the commit whose run is still taking them, or that there are none. */
type Reference = { ready: string } | { waiting: string } | 'missing';

/**
 * The reference for a stacked PR: the branch tip's screenshots from its newest PR run
 * (lib/pr-run.ts). So only the PR's changes show. Waiting while running; 'missing' without run or
 * expired.
 *
 * @param io
 * @param s
 * @param base branch tip built on
 * @param dir
 */
function stackedReference(io: Io, s: Settings, base: string, dir: string): Reference {
  const run = newest(
    (
      io.api('GET', `repos/${io.repo}/actions/workflows/${s.workflow}/runs?head_sha=${base}&per_page=20`) as {
        workflow_runs?: ({ id: number; status: string } & TitledRun)[];
      }
    ).workflow_runs?.filter(isPrRun) ?? [],
  );
  if (run?.status !== 'completed') return run ? { waiting: base } : 'missing';
  const into = mkdtempSync(path.join(dir, 'run-'));
  return io.artifact(run.id, into) === 'ok' ? { ready: into } : 'missing';
}

/**
 * Checks the base a PR's run claims: on main, no older than the PR's merge base, else throws.
 *
 * @param io
 * @param base
 * @param head the PR's head, null for mockups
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
 * Main's shots of the base, downloaded under `dir`, or why not. From main's newest screenshot push
 * run on the base, else its newest successful non-mockup hand run. Else from
 * the commit the base's run names (same-as.ts).
 */
function reference(io: Io, s: Settings, base: string, dir: string): Reference {
  const runs = (event: string, rest: string) =>
    (
      io.api(
        'GET',
        `repos/${io.repo}/actions/workflows/${s.workflow}/runs?event=${event}&branch=${encodeURIComponent(io.main)}&head_sha=${base}&${rest}`,
      ) as { workflow_runs?: { id: number; status: string }[] }
    ).workflow_runs ?? [];
  const fresh = () => mkdtempSync(path.join(dir, 'run-'));
  const push = newest(runs('push', 'per_page=10'));
  // A push run's conclusion is ignored: shots upload after tests pass, and later report jobs may
  // fail it.
  if (push?.status === 'completed') {
    const into = fresh();
    if (io.artifact(push.id, into) === 'ok') return { ready: into };
  }
  // Commits without push runs (Actions-token merges, as Dependabot's can be) get hand-run shots.
  // REST gives no dispatch inputs, so only the manifest tells mockups apart.
  const byHand = runs('workflow_dispatch', 'status=success&per_page=20').toSorted((a, b) => b.id - a.id);
  // Hand runs must succeed, which also excludes ones cancelled after upload. Only running push runs
  // are waited for; a hand run's finish settles its waiters (find.ts).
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
  // No push run ([skip ci], Actions-token merge, no workflow run) and no hand run: nothing will
  // finish. So missing, not waiting.
  if (!push) return 'missing';
  if (push.status !== 'completed') return { waiting: base };
  const same = sameAs(io.api, io.repo, push.id);
  return same ? reference(io, s, same, dir) : 'missing';
}

/** A PR as GraphQL gives it here. */
type PullData = {
  author: { login: string; __typename: string } | null;
  headRefName: string;
  body: string;
  autoMergeRequest: { enabledAt: string } | null;
};

/**
 * The PR, as the status rule reads it.
 */
function pullFacts(io: Io, number: number) {
  const [owner = '', name = ''] = io.repo.split('/');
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
 * The `PR / Visual changes` status on a commit, or null. Only the rule's source's: a PR's workflow could
 * post that name.
 */
function statusOn(io: Io, sha: string) {
  return verdictOn(io.api, io.repo, sha, fromSource(io.statusApp?.()));
}

/** A file's SHA-256, '' when there is none. */
function hashOf(file: string) {
  return existsSync(file) ? createHash('sha256').update(readFileSync(file)).digest('hex') : '';
}

/** How many of a PR's commits, and force-pushed heads, earlierResult looks at most, each. */
export const HEADS_LOOKED_AT = 30;

/** A force-push, as GraphQL gives it here. */
type ForcePush = {
  beforeCommit?: { oid: string } | null;
  afterCommit?: { oid: string } | null;
};

/**
 * The heads a PR's force-pushes replaced and made, newest first, via GraphQL. REST names only the
 * new head; after a rebase the mark sits on the replaced one.
 */
function forcePushedHeads(io: Io, number: number): string[] {
  const [owner = '', name = ''] = io.repo.split('/');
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
 * The PR's shown result and its commit: `PR / Visual changes` on `head`, else on earlier heads,
 * newest first. Only the rule's source counts (lib/status-source.ts). First-shown times come only
 * from its statuses, as PRs edit other text.
 */
export function earlierResult(io: Io, number: number, head: string) {
  // A stacked PR's shared head counts: marks carry only for the same fingerprint.
  const commits = (pages(io.api, `repos/${io.repo}/pulls/${number}/commits`) as { sha: string }[])
    .map((c) => c.sha)
    .reverse()
    .filter((sha) => sha !== head)
    .slice(0, HEADS_LOOKED_AT);
  const heads = [...new Set([head, ...commits, ...forcePushedHeads(io, number)])];
  // Force-pushed heads keep marks across rebases. It stops at a mark or markless success, so
  // returning results show afresh.
  for (const sha of heads) {
    const found = statusOn(io, sha);
    if (found && (readMark(found.description) || found.state === 'success')) {
      return { sha, ...found };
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
 * What decides layout besides pictures: the minor share and minor changes. Over the upload limit,
 * also picked pictures, lest the record's links land on others.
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
 * How much a `count`-picture section grows after upload: each `./01.png` becomes a link, the record
 * gains ids and commas.
 */
export function growth(section: string, count: number) {
  const files = new Set(Array.from({ length: count }, (_, i) => pictureFile(i)));
  let n = count * (SAMPLE_ID.length + 1);
  for (const [, local, file] of section.matchAll(/"(\.\/(\d+\.png))"/g)) {
    if (files.has(must(file))) n += assetLink(SAMPLE_ID).length - must(local).length;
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
    // One picture of three patches side by side: the changed place in main's shot, the PR's,
    // pixelmatch's diff, equally enlarged.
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
 * The finished section for `links`, by keyOf. GitHub caps descriptions at 65,536 characters. So tables over
 * MAX_CHARS less 20,000 and `slack` drop smallest screens, saying how many. `left` screens aren't dropped
 * twice.
 *
 * @param io
 * @param input slack: growth from links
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
    const last = screen(must(droppable[droppable.length - 1]));
    shown = shown.filter((r) => screen(r) !== last);
  }
  return section;
}

/**
 * Rewrites the description's owner boxes. Re-read just before writing, only while at `head`: a
 * tick made since is for this head.
 */
function rewrite(io: Io, number: number, head: string, edit: (body: string) => string, unticks: boolean) {
  const pr = io.api('GET', `repos/${io.repo}/pulls/${number}`) as {
    head: { sha: string };
    body?: string | null;
  };
  if (pr.head.sha !== head) return;
  const body = pr.body ?? '';
  const next = edit(body);
  if (next === body) return;
  io.api('PATCH', `repos/${io.repo}/pulls/${number}`, { body: next });
  io.log(
    unticks && unticked(body) !== body
      ? `visual-review: #${number} has a new head: its Screens approved box is open again`
      : `visual-review: #${number}: its Checklist holds the boxes it needs now`,
  );
}

/**
 * Posts the verdict on a commit, under each name the rule needs (verdict.ts). It uses the other
 * app's token where the rule asks for it.
 */
function post(io: Io, { number, run }: Target, sha: string, st: Status) {
  const url = `https://github.com/${io.repo}/actions/runs/${run}`;
  if (runHolds(io.api, io.repo, sha, fromSource(io.statusApp?.()), url)) {
    io.log(`visual-review: #${number}: the row says how a screenshot run stands, so no verdict yet`);
    return;
  }
  const shown = unmarked(st.description, url);
  const route = `repos/${io.repo}/statuses/${sha}`;
  for (const context of names({ old: io.oldName?.() ?? true })) {
    const body = { state: st.state, context, ...shown };
    if (io.appToken && io.statusApp?.() !== undefined) io.api('POST', route, body, { token: io.appToken });
    else io.api('POST', route, body);
  }
  io.log(`visual-review: #${number} ${st.state}: ${st.description}`);
  if (io.statusApp?.() !== undefined && !io.appToken) {
    io.log(`::warning::The branch rule takes ${CONTEXT} only from another app, and there is no token for it`);
  }
}

/** Whether the PR's base changed after `since`, so its screens are compared with another branch. */
function retargeted(io: Io, number: number, since: string) {
  const events = pages(io.api, `repos/${io.repo}/issues/${number}/events`) as {
    event?: string;
    created_at?: string;
  }[];
  return events.some(
    (e) =>
      (e.event === 'base_ref_changed' || e.event === 'automatic_base_change_succeeded') &&
      Date.parse(e.created_at ?? '') >= Date.parse(since),
  );
}

/**
 * Answers a tick from the head's last status, comparing nothing. False asks for a full review. A
 * re-run keeps its id, so the status must be newer than the run's end.
 */
function answerTick(io: Io, target: Target, run: { head_sha: string; updated_at?: string }) {
  const head = run.head_sha;
  const pr = io.api('GET', `repos/${io.repo}/pulls/${target.number}`) as {
    head: { sha: string };
    body?: string | null;
  };
  const shown = parseRecord(pr.body ?? '');
  if (pr.head.sha !== head || shown?.sha !== head || shown.run !== target.run) return false;
  // a missing box is added back, and a new base compared, only by a full review
  if (approvalOf(pr.body) === 'missing' || retargeted(io, target.number, run.updated_at ?? '')) return false;
  // a GIF attached since the page was made needs a full review to put it there
  if (shown.page && (parsePage(shown.page).gifs ?? '') !== gifKey(gifRefs(pr.body ?? ''))) return false;
  // and a slot added or removed needs one to place the screens
  if ((shown.slots ?? '') !== slotKey(pr.body ?? '')) return false;
  const ours = fromSource(io.statusApp?.());
  const last = verdictOn(io.api, io.repo, head, (s: Parameters<typeof ours>[0] & { created_at?: string }) => {
    return ours(s) && Date.parse(s.created_at ?? '') >= Date.parse(run.updated_at ?? '');
  });
  const st = tickStatus(last?.description, pr.body);
  if (!st) return false;
  post(io, target, head, st);
  return true;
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
    status?: string;
    updated_at?: string;
  };
  if (io.ticked && target.kind === 'pr' && answerTick(io, target, run)) return target.number;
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

  const built = manifest?.base ?? '';
  // A stacked PR built on another branch's tip, which main has no shots of. Its reference is that
  // branch's finished shots.
  const stacked = manifest !== null && target.kind === 'pr' && !reaches(io, built, io.main);
  const base = stacked ? tipOf(io, built) : built;
  const onto = stacked ? 'the branch below it' : 'main';
  const theirs = mkdtempSync(path.join(tmpdir(), 'main-'));
  const assess = (): {
    result: Result;
    compared: { rows: Line[]; changes: Change[]; before: string } | null;
  } => {
    if (!manifest) {
      // No shots passes only from a successful run; expired artifacts and failed or cancelled runs
      // don't.
      if (got === 'none' && run.conclusion === 'success') {
        return { result: { kind: 'no-shots' }, compared: null };
      }
      return { result: { kind: 'job-failed', job: s.job }, compared: null };
    }
    const ref = stacked ? stackedReference(io, s, base, theirs) : reference(io, s, base, theirs);
    if (ref === 'missing') {
      return {
        result: { kind: 'no-reference', base, workflow: s.workflow },
        compared: null,
      };
    }
    if ('waiting' in ref) return { result: { kind: 'waiting', base: ref.waiting }, compared: null };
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
        main: fingerprint(changes.map((c) => ({ name: c.file, after: hashOf(path.join(ref.ready, c.file)) }))),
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
  // A table is wanted but impossible: no main shots, or a failed run. Replace the stale "Waiting
  // for screenshots" note (waiting.ts), keeping the record for picture reuse. Only PRs with a
  // visual-review block have one.
  const unsettled = (r: Result, base: string) => {
    if (!record || record.sha === run.head_sha) return;
    const sha = run.head_sha.slice(0, 7);
    const why =
      r.kind === 'no-reference'
        ? `${onto} has no screenshots of \`${base.slice(0, 7)}\` to compare with. ${stacked ? 'Push the PR below it, or update this branch' : `Run \`${s.workflow}\` by hand on main, or update this branch`}; the table appears when the review runs again.`
        : r.kind === 'job-failed'
          ? `the screenshot run \`${s.job}\` failed. The table appears once a run on this head passes.`
          : r.kind === 'waiting'
            ? `waiting for ${stacked ? "the branch below's" : "main's"} screenshots of \`${r.base.slice(0, 7)}\`. The table appears when they exist.`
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
    // Hands attach (ci#144) its work: pictures for a changed result, else the re-rendered table.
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
    const slots = slotKey(body);
    const slotted = slots ? { slots } : {};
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
      const links = new Map(pictures.map((p, i) => [keyOf(p), assetLink(must(record.assets[i]))]));
      const { assets, ...rest } = record;
      delete rest.page;
      delete rest.slots;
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
        record: {
          ...rest,
          run: Math.max(rest.run, target.run),
          ...(kept ? { page: record.page } : {}),
          ...slotted,
        },
        section: kept ? section.replaceAll(PAGE_MARK, () => pageLine(io.repo, kept)) : section,
        pictures: [],
        assets,
        legacy: [],
      });
      if (!kept) ask?.(request);
      return;
    }
    if (result.screens === 0 && !record && legacy.length === 0) return;
    // The upload's first edit starts a description run. So one that finds this upload unfinished
    // never starts it again: an upload that always fails would loop. The next push or shots retry.
    const unfinished = record?.sha === run.head_sha && record.run === target.run && record.assets.length === 0;
    if (io.ticked && unfinished && record.fingerprint === result.fingerprint && pictures.length > 0) {
      io.log(`visual-review: #${number}'s pictures were already sent to be attached: not sending them again`);
      return;
    }
    const files = pictureBytes(io, { pictures, changes, before: mainShots, after: mine });
    const links = new Map(pictures.map((p, i) => [keyOf(p), `./${must(files[i]).name}`]));
    hand(
      {
        record: {
          sha: run.head_sha,
          fingerprint: result.fingerprint,
          format: UPLOAD_FORMAT,
          layout,
          run: target.run,
          ...slotted,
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
  // Whether this head already has a result with screens. The first is the head's first look, so any
  // existing tick was the last head's.
  const looked = readMark(statusOn(io, run.head_sha)?.description) !== null;
  // The Screens approved tick stands when a rebase changed neither the PR's own change nor a
  // picture. The owner approved exactly this on the last head.
  const carried = () => {
    if (looked || !before || approvalOf(facts.body) !== 'ticked' || !approvedSame(before, result)) return false;
    try {
      return sameChange(io.api, io.repo, base, before.sha, run.head_sha);
    } catch (error) {
      io.log(`visual-review: couldn't compare #${number} with its last head: ${(error as Error).message}`);
      return false;
    }
  };
  // The coverage check's asks (GIF-less feature, new crawl exceptions), read after comparison as
  // new screens come from shots. Bot PRs have none of these boxes.
  const asks = (kept: boolean) =>
    facts.pull.bot || result.kind !== 'compared'
      ? undefined
      : prAsks({
          api: io.api,
          repo: io.repo,
          number,
          head: run.head_sha,
          base,
          // a tick on a head's first result waives nothing
          body: looked ? facts.body : unticked(facts.body, kept),
          mine,
          before: compared?.before ?? null,
        });
  // Each box is there only while ticking it would change something. A result that says nothing
  // about the screens yet leaves them as they are.
  const wanted = (asked: ReturnType<typeof asks>): WantedBox[] => {
    if (facts.pull.bot || (result.kind !== 'compared' && result.kind !== 'no-shots')) return [];
    const screens = result.kind === 'compared' && result.screens > 0 && !result.tall?.length && !result.noPhone?.length;
    return [
      { label: 'Screens approved', wanted: screens },
      { label: 'New exceptions approved', wanted: asked?.exceptions === true },
      { label: 'No GIF needed', wanted: Boolean(asked?.gif), ...(asked?.gif ? { note: asked.gif } : {}) },
    ];
  };
  const postStatus = () => {
    const shown = result.kind === 'compared' ? shownAt(result.fingerprint, before?.description, io.now()) : io.now();
    const kept = carried();
    const asked = asks(kept);
    // A tick on a head's first result was the last head's.
    const old =
      !facts.pull.bot &&
      !looked &&
      tickedBoxes(facts.body) > 0 &&
      ((result.kind === 'compared' && result.screens > 0) ||
        (asked !== undefined && coverageGate(asked.verdict, asked.diff, 'open') !== undefined));
    const boxes = wanted(asked);
    const edit = (body: string) => syncBoxes(old ? unticked(body, kept) : body, boxes);
    // Edited before the head's looked-at status is posted. A failed edit leaves the head unmarked,
    // so the next run tries again.
    const text = edit(facts.body);
    if (text !== facts.body) rewrite(io, number, run.head_sha, edit, old && !kept);
    if (kept) io.log(`visual-review: #${number} is rebased, its pictures the same: Screens approved stays ticked`);
    const cov = asked && coverageGate(asked.verdict, asked.diff, exceptionsBoxOf(text));
    const st = status({
      result,
      pull: {
        ...facts.pull,
        approval: approvalOf(text),
        ...(cov ? { coverage: cov } : {}),
      },
      shown,
    });
    post(io, target, run.head_sha, st);
  };
  // A run being re-run posts its own states. Its end reviews again.
  const running = run.status !== undefined && run.status !== 'completed';
  if (!running) postStatus();
  // Main's run may have finished between reading it and posting "waiting". Its review found nothing
  // waiting, so look again. A running base run leaves the status waiting; its finish re-reviews
  // (find.ts). Without any, it fails.
  if (!running && result.kind === 'waiting') {
    ({ result, compared } = assess());
    if (result.kind !== 'waiting') postStatus();
  }
  publish();
  if (facts.headRefName.startsWith('dependabot/npm_and_yarn/')) {
    try {
      io.log(io.enable(number));
    } catch (error) {
      // Auto-merge is a convenience: autofix retries enable.ts when the next check completes. A
      // refused BOT_PR_TOKEN is reported for the owner, but the job succeeds, as attach needs it.
      const level = error instanceof MergeTokenError ? 'error' : 'warning';
      io.log(`::${level}::couldn't turn auto-merge on: ${(error as Error).message}`);
    }
  }
  return number;
}
