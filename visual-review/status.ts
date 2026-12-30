// What the `PR / Visual changes` status says (ci#64): changed screens may merge when a person will see
// them. Pure: review.ts gathers facts and posts.

import { createHash } from 'node:crypto';
import { must } from '../lib/must.ts';

/** GitHub's limit on a commit status's description. */
export const MAX_DESCRIPTION = 140;
/** The status's name: the required check. */
export const CONTEXT = 'PR / Visual changes';
/** Its name before ci#465, posted too while a branch rule still requires it. */
export const OLD_CONTEXT = 'Visual changes';
/** Every name the verdict goes by, the one to read first leading. */
export const CONTEXTS = [CONTEXT, OLD_CONTEXT] as const;

/**
 * How the screenshot run's own states begin on the verdict's row (visual-shots/row.ts,
 * visual-coverage/progress.ts). No verdict begins so, and no reader takes one for a verdict.
 */
export const RUN_PREFIX = 'Screenshots:';

/** Whether a description says how the screenshot run stands, not what the review found. */
export function isRunState(description: string | null | undefined) {
  return description?.startsWith(RUN_PREFIX) ?? false;
}

/**
 * The status as GitHub gets it, its mark moved from the description to the link's fragment. The
 * owner doesn't read it there, and a PR still can't edit it.
 */
export function unmarked(description: string, url: string) {
  const m = / \[vr:([0-9a-f]{8}@\d{1,12}(?:\+t)?(?:~[0-9a-f]{8})?)\]$/.exec(description);
  return m
    ? { description: description.slice(0, m.index), target_url: `${url}#vr:${m[1]}` }
    : { description, target_url: url };
}

/** A status read back, its mark on the description again. An older one holds it there already. */
export function marked(found: { description: string; target_url?: string | null }) {
  // the mark as it ends the link, a literal here so mutation testing sees it
  const m = /#vr:([0-9a-f]{8})@(\d{1,12})(\+t)?(~[0-9a-f]{8})?$/.exec(found.target_url ?? '');
  return m ? `${found.description} [vr:${m[1]}@${m[2]}${m[3] ?? ''}${m[4] ?? ''}]` : found.description;
}

/** What the comparison found for the head. */
export type Result =
  | { kind: 'compared'; screens: number; fingerprint: string; main?: string; tall?: string[]; noPhone?: string[] }
  | { kind: 'no-shots' }
  | { kind: 'job-failed'; job: string }
  | { kind: 'waiting'; base: string }
  | { kind: 'no-reference'; base: string; workflow: string };

/**
 * What coverage asks of a PR (visual-coverage/gate.ts): a missing feature GIF, or unapproved
 * new crawl exceptions.
 */
export type Coverage = {
  /** the failure to show, or null when everything the PR needs is approved */
  blocked: string | null;
  /** the success line for what it needs: "GIF in place" */
  what: string;
  /** a short hash of what it needs, so the head's mark says it was looked at */
  hash: string;
};

/**
 * The PR, as the rule reads it. Bot PRs have no box. Their changed screens pass with auto-merge
 * off and fail with it on, as the owner's name there accepts nothing.
 */
export type Pull = {
  /** a bot's PR: its author is a bot, or its branch is `bot/*` */
  bot: boolean;
  /** whether auto-merge is on */
  autoMerge: boolean;
  /** the description's Screens approved box (approvalOf) */
  approval: Approval;
  /** what the coverage check asks of it, absent when nothing (a bot's PR has none) */
  coverage?: Coverage;
};

export type Status = {
  state: 'success' | 'failure' | 'pending';
  /** at most MAX_DESCRIPTION characters */
  description: string;
};

/**
 * A result's fingerprint: 8 hex of SHA-256 over changed screens' names and "after" hashes,
 * name-ordered. Input order doesn't matter.
 *
 * @param changes `after`: picture SHA-256 hex, '' for removed
 */
export function fingerprint(changes: { name: string; after: string }[]) {
  const lines = changes
    .map(({ name, after }) => `${name}\t${after}`)
    .sort()
    .join('\n');
  return createHash('sha256').update(lines).digest('hex').slice(0, 8);
}

/**
 * A result's mark: `[vr:<hash>@<epoch>]`, on the status, which PRs can't edit. A
 * `+t` says the Screens approved box alone decides it (tickStatus). A closing `~<hash>` is main's
 * pictures of the same screens, for `approvedSame`.
 *
 * @param hash
 * @param shown epoch seconds
 * @param tickOnly
 * @param main
 */
export function mark(hash: string, shown: number, tickOnly = false, main?: string) {
  return `[vr:${hash}@${Math.floor(shown)}${tickOnly ? '+t' : ''}${main ? `~${main}` : ''}]`;
}

/**
 * The fingerprint and first-shown time a description ends with, or null.
 * The description is read back from GitHub, so anything else is null.
 */
export function readMark(
  description: string | null | undefined,
): { hash: string; shown: number; tickOnly?: true; main?: string } | null {
  const m = /\[vr:([0-9a-f]{8})@(\d{1,12})(\+t)?(?:~([0-9a-f]{8}))?\]$/.exec(description ?? '');
  return m
    ? {
        hash: must(m[1]),
        shown: Number(m[2]),
        ...(m[3] ? { tickOnly: true as const } : {}),
        ...(m[4] ? { main: m[4] } : {}),
      }
    : null;
}

/**
 * The Screens approved box: ticked, open, or not in the description. A person's changed screens
 * need it ticked, even with auto-merge; open or missing fails.
 */
export type Approval = 'ticked' | 'open' | 'missing';

/** Where a comment, a fenced block or an inline span that opens here ends, and whether it is hidden. */
function tokenAt(text: string, mark: string, open: number): { end: number; hidden: boolean } {
  const end = open + mark.length;
  if (mark === '<!--') {
    const close = text.indexOf('-->', open + 4);
    return { end: close === -1 ? text.length : close + 3, hidden: true };
  }
  if (mark.length >= 3 && text.includes('```', end)) return { end: text.indexOf('```', end) + 3, hidden: true };
  // an inline span: its closing run is as long, on the same line
  const line = text.indexOf('\n', end);
  const rest = text.slice(end, line === -1 ? text.length : line);
  const close = [...rest.matchAll(/`+/g)].find((c) => c[0].length === mark.length);
  return { end: close ? end + close.index + close[0].length : end, hidden: false };
}

/**
 * Blanks HTML comments and code fences, keeping positions. An unclosed comment hides the rest; a
 * `<!--` in code is text. By hand: CodeQL flags a comment regexp.
 */
export function blanked(text: string) {
  const blank = (s: string) => s.replace(/[^\n]/g, ' ');
  const token = /<!--|`+/g;
  let out = '';
  let from = 0;
  for (let m = token.exec(text); m; m = token.exec(text)) {
    const open = m.index;
    const { end, hidden } = tokenAt(text, m[0], open);
    if (hidden) {
      out += text.slice(from, open) + blank(text.slice(open, end));
      from = end;
    }
    token.lastIndex = end;
  }
  return out + text.slice(from);
}

/**
 * Every box only the owner ticks (visual-coverage/ reads "New exceptions approved" and "No GIF
 * needed").
 */
export const OWNER_LABELS = [
  'Screens approved',
  'New exceptions approved',
  'No GIF needed',
  'Slow tests approved',
] as const;

export type OwnerLabel = (typeof OWNER_LABELS)[number];

/**
 * Each owner box in `text`: its mark's place, tick and lower-case label. The template's
 * `**You:**` may sit before the label. A literal, as Semgrep refuses a built regex, and
 * inside the function so mutation testing sees it.
 */
function marks(text: string) {
  const box =
    /^([ \t>]*(?:[-*+]|\d+[.)])[ \t]+\[)([ xX])\][ \t]+[*_]*(?:you:[*_]*(?:[ \t]+[*_]*)?)?(screens approved|new exceptions approved|no gif needed|slow tests approved)\b/gim;
  return [...text.matchAll(box)].map((m) => ({
    at: m.index + must(m[1]).length,
    ticked: m[2] !== ' ',
    label: must(m[3]).toLowerCase(),
  }));
}

/** Whether a line holds this box. */
export function isBoxLine(line: string, label: OwnerLabel) {
  return marks(line).some((box) => box.label === label.toLowerCase());
}

/** The boxes a reader sees of one label, Screens approved unless named. */
function boxes(body: string, label: OwnerLabel = 'Screens approved') {
  return marks(blanked(body)).filter((box) => box.label === label.toLowerCase());
}

/**
 * Whether the Screens approved box, or `label`'s, is ticked, all of them if several; commented or
 * fenced ones don't count. Read here, as only this status knows which screens changed.
 */
export function approvalOf(body: string | null | undefined, label?: OwnerLabel): Approval {
  const found = boxes(body ?? '', label);
  if (found.length === 0) return 'missing';
  return found.every((b) => b.ticked) ? 'ticked' : 'open';
}

/** How many owner boxes (OWNER_LABELS) are ticked, or how many of `label`'s. */
export function tickedBoxes(body: string | null | undefined, label?: OwnerLabel) {
  const wanted = label?.toLowerCase();
  return marks(blanked(body ?? '')).filter((b) => b.ticked && (!wanted || b.label === wanted)).length;
}

/**
 * The description with every owner box open again, but "Slow tests approved". Its tick is for the
 * tests listed under it, not for a head. test-limits/box.ts opens it when the list changes.
 *
 * @param body
 * @param keepScreens leaves Screens approved ticked too (approvedSame)
 */
export function unticked(body: string, keepScreens = false) {
  let out = body;
  // an open box's mark is a space already, so writing a space there changes nothing
  for (const { at, label } of marks(blanked(body))) {
    if (label === 'slow tests approved' || (keepScreens && label === 'screens approved')) continue;
    out = `${out.slice(0, at)} ${out.slice(at + 1)}`;
  }
  return out;
}

/**
 * Whether an earlier head's status says the owner approved exactly these pictures. That is the
 * PR's and main's of each changed screen, byte for byte. A mark from before main's were kept says nothing.
 */
export function approvedSame(was: { state: string; description: string } | null, now: Result): boolean {
  if (was?.state !== 'success' || now.kind !== 'compared' || !now.main) return false;
  const last = readMark(was.description);
  return (
    / screens? changed, approved\b/.test(was.description) && last?.hash === now.fingerprint && last.main === now.main
  );
}

/** How a failed status for want of main's shots of `base` begins. */
function noReference(base: string): string {
  return `Main has no screenshots of ${base.slice(0, 7)}:`;
}

/**
 * Whether a `PR / Visual changes` status awaits or lacked main's shots of commit `short`. That commit's
 * main run (push or hand) settles both (find.ts).
 *
 * @param st the status from the rule's source, or null
 * @param short the commit's first 7 characters
 */
export function waitsOnMain(st: { state: string; description: string } | null, short: string) {
  if (st?.state === 'pending') return st.description.endsWith(` of ${short}`);
  return st?.state === 'failure' && st.description.startsWith(noReference(short));
}

/**
 * "1 screen" or "3 screens".
 */
function screens(n: number): string {
  return `${n} screen${n === 1 ? '' : 's'}`;
}

type Changed = Extract<Result, { kind: 'compared' }>;

/** The status of a run with no screenshots to compare yet: waiting, or no reference, or a failed job. */
function noShotsStatus(result: Result): Status | undefined {
  switch (result.kind) {
    case 'waiting':
      return { state: 'pending', description: `Waiting for main's screenshots of ${result.base.slice(0, 7)}` };
    case 'no-reference':
      return {
        state: 'failure',
        // A hand run on main makes shots as a push run does, fixing even commits with no push run.
        // It runs main's head, so only while main is at the base. Later, update the branch.
        description: clip(
          `${noReference(result.base)} run ${result.workflow} by hand (Actions → Run workflow) while main is at ${result.base.slice(0, 7)}, or update this PR's branch`,
        ),
      };
    case 'job-failed':
      return { state: 'failure', description: clip(`No screenshots: ${result.job} failed`) };
    case 'compared':
    case 'no-shots':
      return undefined;
  }
}

/** A screenshot nobody could review: taller than a screen, or a new screen with no phone shot. */
function shotProblem(result: Result): Status | undefined {
  if (result.kind !== 'compared') return undefined;
  if (result.tall?.length) {
    // A capture of a whole scrolling page (ci#247): never a screen anyone reviews.
    const [first, ...rest] = result.tall;
    return {
      state: 'failure',
      description: clip(
        `${must(first).split('/').pop()}${rest.length ? ` and ${rest.length} more are` : ' is'} taller than one screen: capture one screen, not the whole page`,
      ),
    };
  }
  if (!result.noPhone?.length) return undefined;
  // A new screen shot on a desktop only (ci#257): the phone is shown first, so it is never left out.
  const [first, ...rest] = result.noPhone;
  return {
    state: 'failure',
    description: clip(
      `No phone shot of ${first}${rest.length ? ` and ${rest.length} more new screens` : ''}: take each new screen on a phone too`,
    ),
  };
}

/** What a change still needs before it passes: nothing for a bot with auto-merge off, else a tick. */
function untickedStatus(changed: Changed, pull: Pull, tag: string): Status | undefined {
  const n = screens(changed.screens);
  if (pull.bot) {
    if (!pull.autoMerge) return { state: 'success', description: `${n} changed: see the table${tag}` };
    return {
      state: 'failure',
      description: `${n} changed, and this PR merges itself. Turn auto-merge off to look${tag}`,
    };
  }
  if (pull.approval === 'ticked') return undefined;
  return {
    state: 'failure',
    description:
      pull.approval === 'open'
        ? `${n} changed: tick "Screens approved" in the Checklist once you've looked at them${tag}`
        : `${n} changed: add the "Screens approved" box to the Checklist${tag}`,
  };
}

const unchangedStatus = (result: Result): Status => ({
  state: 'success',
  description: result.kind === 'no-shots' ? 'No screens taken' : 'No visual changes',
});

/** Approved screens, what coverage says, or both. */
function passedStatus(changed: { screens: number } | null, cov: Coverage | undefined, tag: string): Status {
  const what = cov ? `${cov.what}` : '';
  if (!changed) return { state: 'success', description: `${what}${tag}` };
  const said = what ? `; ${what}` : '';
  return { state: 'success', description: `${screens(changed.screens)} changed, approved${said}${tag}` };
}

/**
 * The status for a head. review.ts unticks the box on a new head, so what merges
 * was approved. The same change and pictures (rebase.ts) keep it.
 * Agents never tick it (pr-template/hook.ts). check-body.ts checks description shape, never read
 * here.
 */
export function status({
  result,
  pull,
  shown,
}: {
  result: Result;
  pull: Pull;
  /**
   * when this result was first shown, epoch seconds: from the previous status with the same
   * fingerprint, else now
   */
  shown: number;
}): Status {
  const early = noShotsStatus(result) ?? shotProblem(result);
  if (early) return early;
  const cov = pull.bot ? undefined : pull.coverage;
  const changed = result.kind === 'compared' && result.screens > 0 ? result : null;
  if (!changed && !cov) return unchangedStatus(result);
  // `+t`: a person's changed screens, with nothing for coverage to judge
  const tickOnly = Boolean(changed) && !pull.bot && !cov;
  // with no changed screen the check's own hash marks the head, and it asks something
  const tag = ` ${mark(changed ? changed.fingerprint : (cov as Coverage).hash, shown, tickOnly, changed?.main)}`;
  const open = changed && untickedStatus(changed, pull, tag);
  if (open) return open;
  if (cov?.blocked) {
    return { state: 'failure', description: `${clip(cov.blocked, MAX_DESCRIPTION - tag.length)}${tag}` };
  }
  return passedStatus(changed, cov, tag);
}

/**
 * What a tick or untick asks for, from the head's last status. null when that status has no `+t`
 * mark.
 *
 * @param previous the head's `PR / Visual changes` description, from the rule's source
 * @param body the description as it is now
 */
export function tickStatus(previous: string | null | undefined, body: string | null | undefined): Status | null {
  const last = readMark(previous);
  const count = /^([1-9]\d*) screens? changed\b/.exec(previous ?? '');
  if (!last?.tickOnly || !count) return null;
  return status({
    result: { kind: 'compared', screens: Number(count[1]), fingerprint: last.hash, main: last.main },
    pull: { bot: false, autoMerge: false, approval: approvalOf(body) },
    shown: last.shown,
  });
}

/**
 * The description with every Screens approved box open, to tell an edit of those boxes from any
 * other.
 */
export function approvalsOpened(body: string) {
  let out = body;
  for (const { at } of boxes(body)) out = `${out.slice(0, at)} ${out.slice(at + 1)}`;
  return out;
}

/**
 * A description cut to fit, for one that holds text from elsewhere (a job's
 * name).
 */
function clip(text: string, max: number = MAX_DESCRIPTION) {
  return text.length <= max ? text : `${text.slice(0, max - 1)}…`;
}

/**
 * Whether the first-shown time carries over: the same fingerprint keeps its time (the mark's); else
 * it is now.
 *
 * @param hash this result's fingerprint
 * @param previous the previous status's description
 * @param now epoch seconds
 */
export function shownAt(hash: string, previous: string | null | undefined, now: number) {
  const before = readMark(previous);
  return before && before.hash === hash ? before.shown : now;
}
