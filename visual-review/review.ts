// One review (ci#64) of a PR or mockup: shots against main's, the attach job's table and
// `PR / Visual changes` status. It runs main's code with the Actions token, checking nothing out. Shots
// are only artifact bytes. PR-written data is checked where read.
import { gifKey, gifRefs } from './before-after/gifs.ts';
import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pages } from '../lib/github.ts';
import { fromSource } from '../lib/status-source.ts';
import { names, runHolds, verdictOn } from './verdict.ts';
import { parseUpload } from '../describe/describe.ts';
import { MergeTokenError } from '../dependabot-merge/enable.ts';
import { parseManifest, MANIFEST } from '../visual-shots/shots.ts';
import type { Manifest } from '../visual-shots/shots.ts';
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
  phoneless,
  keyOf,
  leftOut,
  lines,
  pageLine,
  pick,
  screenOf,
} from './table.ts';
import { screenTitles } from './before-after/model.ts';
import { prAsks } from '../visual-coverage/pr.ts';
import { coverageGate, exceptionsBoxOf } from '../visual-coverage/gate.ts';
import { syncBoxes } from '../lib/owner-box.ts';
import type { WantedBox } from '../lib/owner-box.ts';
import type { Settings } from './settings.ts';
import type { Pull, Result, Status } from './status.ts';
import type { Comment } from '../describe/describe.ts';
import type { Line } from './table.ts';
import type { Change } from './compare.ts';
import { must } from '../lib/must.ts';
import { reaches, tipOf, stackedReference, checkBase, reference } from './review-reference.ts';
import { layoutOf, SAMPLE_ID, growth, pictureBytes, render } from './review-publish.ts';
import { UPLOAD_FORMAT } from './review-types.ts';
import type { Io, PageRequest, Target, Handoff } from './review-types.ts';

export { BOT };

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

type Run = { id: number; head_sha: string; conclusion: string | null; status?: string; updated_at?: string };

type Shots = { mine: string; got: ReturnType<Io['artifact']>; manifest: Manifest | null };

/** One review's inputs, read once. */
type Ctx = Shots & {
  target: Target;
  s: Settings;
  io: Io;
  run: Run;
  /** the PR's or issue's description */
  body: string;
  /** a PR stacked on another branch: its reference is that branch's finished shots */
  stacked: boolean;
  base: string;
  onto: string;
  theirs: string;
};

type Compared = { rows: Line[]; changes: Change[]; before: string };
type Assessed = { result: Result; compared: Compared | null };

function shotsOf(io: Io, run: Run): Shots {
  const mine = mkdtempSync(path.join(tmpdir(), 'shots-'));
  const got = io.artifact(run.id, mine);
  const manifest = got === 'ok' ? parseManifest(JSON.parse(readFileSync(path.join(mine, MANIFEST), 'utf8'))) : null;
  if (manifest && manifest.sha !== run.head_sha) {
    throw new Error(`the shots say they're of ${manifest.sha.slice(0, 7)}, not the run's commit`);
  }
  return { mine, got, manifest };
}

/** The description of the mockup's issue, checked against the shots. Nothing to do for a run that is none. */
function issueBody(io: Io, number: number, manifest: Manifest | null) {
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
  return issue.body ?? '';
}

/** The PR's description, or null for a head the PR has moved on from: that head's own run follows. */
function pullBody(io: Io, number: number, sha: string) {
  const pr = io.api('GET', `repos/${io.repo}/pulls/${number}`) as { head: { sha: string }; body?: string | null };
  if (pr.head.sha !== sha) {
    io.log(`visual-review: #${number} has moved on from ${sha.slice(0, 7)}`);
    return null;
  }
  return pr.body ?? '';
}

/** What the shots and main's say. Waits and failures are results too. */
function assess({ s, io, run, got, manifest, mine, stacked, base, theirs }: Ctx): Assessed {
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
    return { result: { kind: 'no-reference', base, workflow: s.workflow }, compared: null };
  }
  if ('waiting' in ref) return { result: { kind: 'waiting', base: ref.waiting }, compared: null };
  const changes = compareShots({ before: ref.ready, after: mine, ratio: s.ratio, minor: s.minor, pixels: io.pixels });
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
}

/** What the description shows now: its record, or the upload comments of a PR from before records. */
type Prior = { record: ReturnType<typeof parseRecord>; legacy: ReturnType<typeof uploads> };

/** Why a wanted table can't be made, or nothing when the result doesn't say. */
function whyNoTable({ s, stacked, onto, base }: Ctx, r: Result) {
  if (r.kind === 'no-reference') {
    const fix = stacked
      ? 'Push the PR below it, or update this branch'
      : `Run \`${s.workflow}\` by hand on main, or update this branch`;
    return `${onto} has no screenshots of \`${base.slice(0, 7)}\` to compare with. ${fix}; the table appears when the review runs again.`;
  }
  if (r.kind === 'job-failed') {
    return `the screenshot run \`${s.job}\` failed. The table appears once a run on this head passes.`;
  }
  if (r.kind !== 'waiting') return '';
  const whose = stacked ? "the branch below's" : "main's";
  return `waiting for ${whose} screenshots of \`${r.base.slice(0, 7)}\`. The table appears when they exist.`;
}

/**
 * A table is wanted but impossible: no main shots, or a failed run. Replace the stale "Waiting for
 * screenshots" note (waiting.ts), keeping the record for picture reuse. Only PRs with a visual-review
 * block have one.
 */
function unsettled(ctx: Ctx, record: Prior['record'], result: Result) {
  const { io, target, run } = ctx;
  if (!record || record.sha === run.head_sha) return;
  const why = whyNoTable(ctx, result);
  if (!why) return;
  const { assets, ...kept } = record;
  io.handoff(
    {
      version: 1,
      kind: 'pr',
      number: target.number,
      head: run.head_sha,
      run: target.run,
      record: { ...kept, sha: run.head_sha, run: Math.max(kept.run, target.run) },
      section: `⚠️ **No table for \`${run.head_sha.slice(0, 7)}\`:** ${why}`,
      pictures: [],
      assets,
      legacy: [],
    },
    [],
  );
}

/** The result's pictures and what the table is drawn from. */
function draftOf({ s, io, target, body, mine }: Ctx, { rows, changes, before }: Compared) {
  const pictures = pick(rows);
  const needed = allPictures(rows).length;
  const request: PageRequest = {
    kind: target.kind,
    number: target.number,
    run: target.run,
    rows,
    gifs: gifRefs(body),
    before,
    after: mine,
    over: needed > UPLOAD_LIMIT,
    runUrl: `https://github.com/${io.repo}/actions/runs/${target.run}`,
  };
  const slots = slotKey(body);
  return {
    rows,
    changes,
    before,
    pictures,
    needed,
    request,
    layout: layoutOf(rows, s.minor, pictures, needed),
    names: screenTitles(rows, [before, mine]),
    left: leftOut(rows, pictures),
    // the page is asked for only where one can be uploaded and there is a screen to show
    ask: rows.length > 0 ? io.page : undefined,
    slotted: slots ? { slots } : {},
  };
}

type Draft = ReturnType<typeof draftOf>;

/** Hands attach (ci#144) its work: pictures for a changed result, else the re-rendered table. */
function hand(
  { io, target, run }: Ctx,
  rest: Omit<Handoff, 'version' | 'kind' | 'number' | 'head' | 'run'>,
  files: { name: string; bytes: Buffer }[] = [],
) {
  const head = { version: 1 as const, kind: target.kind, number: target.number, head: run.head_sha, run: target.run };
  io.handoff({ ...head, ...rest }, files);
}

const tableFor = ({ s, target, base, onto }: Ctx, { rows, left, needed, names }: Draft) => ({
  rows,
  base,
  onto,
  minor: s.minor,
  left,
  needed,
  run: target.run,
  names,
});

/** The record's page, which stands until GitHub deletes it: the same result needs no new one. */
function standingPage({ io }: Ctx, record: Prior['record'], { request }: Draft) {
  const today = new Date(io.now() * 1000).toISOString().slice(0, 10);
  const page = record?.page ? parsePage(record.page) : null;
  // and only while it holds the GIFs the description shows now
  return page && page.until > today && (page.gifs ?? '') === gifKey(request.gifs) ? page : null;
}

/**
 * The same result as the record's: the same pictures on a new head ("Update branch") upload nothing.
 * The table is rendered again from the record's links, for a slot added since.
 */
function sameAsRecorded(record: Prior['record'], fingerprinted: string, { layout, pictures }: Draft) {
  return (
    record !== null &&
    record.fingerprint === fingerprinted &&
    record.format === UPLOAD_FORMAT &&
    record.layout === layout &&
    record.assets.length === pictures.length
  );
}

function republish(ctx: Ctx, record: NonNullable<Prior['record']>, draft: Draft) {
  const { io, target } = ctx;
  const { pictures, ask, request, slotted } = draft;
  const kept = standingPage(ctx, record, draft);
  const links = new Map(pictures.map((p, i) => [keyOf(p), assetLink(must(record.assets[i]))]));
  const { assets, ...rest } = record;
  delete rest.page;
  delete rest.slots;
  const section = render(io, {
    ...tableFor(ctx, draft),
    links,
    // Sized as the upload was, its record's ids counted alike.
    slack: () => assets.length * (SAMPLE_ID.length + 1),
    page: ask !== undefined || kept !== null,
  });
  hand(ctx, {
    // A newer mockup run keeps the table: an older one never overwrites it.
    record: { ...rest, run: Math.max(rest.run, target.run), ...(kept ? { page: record.page } : {}), ...slotted },
    section: kept ? section.replaceAll(PAGE_MARK, () => pageLine(io.repo, kept)) : section,
    pictures: [],
    assets,
    legacy: [],
  });
  if (!kept) ask?.(request);
}

function upload(ctx: Ctx, { record, legacy }: Prior, fingerprinted: string, draft: Draft) {
  const { io, target, run, mine } = ctx;
  const { pictures, ask, request, slotted, layout, changes, before } = draft;
  // The upload's first edit starts a description run. So one that finds this upload unfinished
  // never starts it again: an upload that always fails would loop. The next push or shots retry.
  const unfinished = record?.sha === run.head_sha && record.run === target.run && record.assets.length === 0;
  if (io.ticked && unfinished && record.fingerprint === fingerprinted && pictures.length > 0) {
    io.log(`visual-review: #${target.number}'s pictures were already sent to be attached: not sending them again`);
    return;
  }
  const files = pictureBytes(io, { pictures, changes, before, after: mine });
  const links = new Map(pictures.map((p, i) => [keyOf(p), `./${must(files[i]).name}`]));
  const section = render(io, {
    ...tableFor(ctx, draft),
    links,
    slack: (text) => growth(text, files.length),
    page: ask !== undefined,
  });
  hand(
    ctx,
    {
      record: {
        sha: run.head_sha,
        fingerprint: fingerprinted,
        format: UPLOAD_FORMAT,
        layout,
        run: target.run,
        ...slotted,
      },
      section,
      pictures: files.map((f) => f.name),
      assets: [],
      legacy: legacy.map((u) => u.nodeId),
    },
    files,
  );
  ask?.(request);
}

function publish(ctx: Ctx, prior: Prior, { result, compared }: Assessed) {
  if (result.kind !== 'compared' && ctx.target.kind === 'pr') {
    unsettled(ctx, prior.record, result);
    return;
  }
  if (result.kind !== 'compared' || !compared || !ctx.manifest) return;
  const draft = draftOf(ctx, compared);
  if (prior.record && sameAsRecorded(prior.record, result.fingerprint, draft)) {
    republish(ctx, prior.record, draft);
    return;
  }
  if (result.screens === 0 && !prior.record && prior.legacy.length === 0) return;
  upload(ctx, prior, result.fingerprint, draft);
}

/** A PR's facts for its status, read once. */
type Seen = {
  facts: ReturnType<typeof pullFacts>;
  before: ReturnType<typeof earlierResult>;
  /**
   * whether this head already has a result with screens. The first is its first look, so any tick
   * then was the last head's
   */
  looked: boolean;
};

/**
 * The Screens approved tick stands when a rebase changed neither the PR's own change nor a picture.
 * The owner approved exactly this on the last head.
 */
function carried({ io, target, run, base }: Ctx, { facts, before, looked }: Seen, result: Result) {
  if (looked || !before || approvalOf(facts.body) !== 'ticked' || !approvedSame(before, result)) return false;
  try {
    return sameChange(io.api, io.repo, base, before.sha, run.head_sha);
  } catch (error) {
    io.log(`visual-review: couldn't compare #${target.number} with its last head: ${(error as Error).message}`);
    return false;
  }
}

type Asked = ReturnType<typeof prAsks> | undefined;

/**
 * The coverage check's asks (GIF-less feature, new crawl exceptions), read after comparison as new
 * screens come from shots. Bot PRs have none of these boxes.
 */
function asks(ctx: Ctx, { facts, looked }: Seen, { result, compared }: Assessed, kept: boolean): Asked {
  const { io, target, run, base, mine } = ctx;
  if (facts.pull.bot || result.kind !== 'compared') return undefined;
  return prAsks({
    api: io.api,
    repo: io.repo,
    number: target.number,
    head: run.head_sha,
    base,
    // a tick on a head's first result waives nothing
    body: looked ? facts.body : unticked(facts.body, kept),
    mine,
    before: compared?.before ?? null,
  });
}

/**
 * Each box is there only while ticking it would change something. A result that says nothing about
 * the screens yet leaves them as they are.
 */
function wanted({ facts }: Seen, result: Result, asked: Asked): WantedBox[] {
  if (facts.pull.bot || (result.kind !== 'compared' && result.kind !== 'no-shots')) return [];
  const screens = result.kind === 'compared' && result.screens > 0 && !result.tall?.length && !result.noPhone?.length;
  return [
    { label: 'Screens approved', wanted: screens },
    { label: 'New exceptions approved', wanted: asked?.exceptions === true },
    { label: 'No GIF needed', wanted: Boolean(asked?.gif), ...(asked?.gif ? { note: asked.gif } : {}) },
  ];
}

/** A tick on a head's first result was the last head's. */
function staleTick({ facts, looked }: Seen, result: Result, asked: Asked) {
  return (
    !facts.pull.bot &&
    !looked &&
    tickedBoxes(facts.body) > 0 &&
    ((result.kind === 'compared' && result.screens > 0) ||
      (asked !== undefined && coverageGate(asked.verdict, asked.diff, 'open') !== undefined))
  );
}

function postStatus(ctx: Ctx, seen: Seen, assessed: Assessed) {
  const { io, target, run } = ctx;
  const { result } = assessed;
  const { facts, before } = seen;
  const shown = result.kind === 'compared' ? shownAt(result.fingerprint, before?.description, io.now()) : io.now();
  const kept = carried(ctx, seen, result);
  const asked = asks(ctx, seen, assessed, kept);
  const old = staleTick(seen, result, asked);
  const boxes = wanted(seen, result, asked);
  const edit = (body: string) => syncBoxes(old ? unticked(body, kept) : body, boxes);
  // Edited before the head's looked-at status is posted. A failed edit leaves the head unmarked,
  // so the next run tries again.
  const text = edit(facts.body);
  if (text !== facts.body) rewrite(io, target.number, run.head_sha, edit, old && !kept);
  if (kept) {
    io.log(`visual-review: #${target.number} is rebased, its pictures the same: Screens approved stays ticked`);
  }
  const cov = asked && coverageGate(asked.verdict, asked.diff, exceptionsBoxOf(text));
  const st = status({
    result,
    pull: { ...facts.pull, approval: approvalOf(text), ...(cov ? { coverage: cov } : {}) },
    shown,
  });
  post(io, target, run.head_sha, st);
}

function enableDependabot(io: Io, number: number, headRefName: string) {
  if (!headRefName.startsWith('dependabot/npm_and_yarn/')) return;
  try {
    io.log(io.enable(number));
  } catch (error) {
    // Auto-merge is a convenience: autofix retries enable.ts when the next check completes. A
    // refused BOT_PR_TOKEN is reported for the owner, but the job succeeds, as attach needs it.
    const level = error instanceof MergeTokenError ? 'error' : 'warning';
    io.log(`::${level}::couldn't turn auto-merge on: ${(error as Error).message}`);
  }
}

/** Reads what a review needs. Null when a mockup's or a moved PR's run has nothing to do. */
function contextOf(target: Target, s: Settings, io: Io, run: Run): Ctx | null {
  const shots = shotsOf(io, run);
  const { manifest } = shots;
  const body =
    target.kind === 'issue' ? issueBody(io, target.number, manifest) : pullBody(io, target.number, run.head_sha);
  if (body === null) return null;
  const built = manifest?.base ?? '';
  // A stacked PR built on another branch's tip, which main has no shots of. Its reference is that
  // branch's finished shots.
  const stacked = manifest !== null && target.kind === 'pr' && !reaches(io, built, io.main);
  const base = stacked ? tipOf(io, built) : built;
  const onto = stacked ? 'the branch below it' : 'main';
  const theirs = mkdtempSync(path.join(tmpdir(), 'main-'));
  return { ...shots, target, s, io, run, body, stacked, base, onto, theirs };
}

/** The PR's side of a review: its status, its table and its auto-merge. */
function reviewPull(ctx: Ctx, assessed: Assessed, prior: Prior) {
  const { io, target, run } = ctx;
  const facts = pullFacts(io, target.number);
  const before = earlierResult(io, target.number, run.head_sha);
  const looked = readMark(statusOn(io, run.head_sha)?.description) !== null;
  const seen = { facts, before, looked };
  // A run being re-run posts its own states. Its end reviews again.
  const running = run.status !== undefined && run.status !== 'completed';
  if (!running) postStatus(ctx, seen, assessed);
  // Main's run may have finished between reading it and posting "waiting". Its review found nothing
  // waiting, so look again. A running base run leaves the status waiting; its finish re-reviews
  // (find.ts). Without any, it fails.
  let now = assessed;
  if (!running && now.result.kind === 'waiting') {
    now = assess(ctx);
    if (now.result.kind !== 'waiting') postStatus(ctx, seen, now);
  }
  publish(ctx, prior, now);
  enableDependabot(io, target.number, facts.headRefName);
}

/**
 * Does one review. Returns the PR's or issue's number, or null when there
 * was nothing to do.
 */
export function review(target: Target, { s, io }: { s: Settings; io: Io }): number | null {
  const run = io.api('GET', `repos/${io.repo}/actions/runs/${target.run}`) as Run;
  if (io.ticked && target.kind === 'pr' && answerTick(io, target, run)) return target.number;
  const ctx = contextOf(target, s, io, run);
  if (!ctx) return target.kind === 'issue' ? null : target.number;
  if (ctx.manifest && !ctx.stacked) checkBase(io, ctx.base, target.kind === 'pr' ? run.head_sha : null);
  const assessed = assess(ctx);
  const record = parseRecord(ctx.body);
  const prior = { record, legacy: record ? [] : uploads(io, target.number) };
  if (target.kind === 'issue') {
    publish(ctx, prior, assessed);
    io.log(`visual-review: mockup on #${target.number}: ${assessed.result.kind}`);
    return target.number;
  }
  reviewPull(ctx, assessed, prior);
  return target.number;
}
