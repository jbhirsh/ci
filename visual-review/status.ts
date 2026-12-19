// What the `Visual changes` commit status says (ci#64): the rule that lets a
// PR whose screens changed merge when a person will see them, and stops one
// that merges itself. Pure: the facts come in, a state and a description go
// out. review.ts gathers the facts and posts the status.
//
// A changed screen on a PR a person merges needs the owner's approval, a box
// in the description's Checklist (`- [ ] **You:** Screens approved ...`) the
// owner ticks once they've looked at the diff page of the finished screens
// (approvalOf). Ticking edits the description, which runs this check again:
//   - box ticked: success, whether or not auto-merge is on, so a PR that
//     merges itself goes in once the owner ticks;
//   - box open, or missing: failure, saying which.
// The tick belongs to one head: review.ts unticks it on the first result of
// any new head (a push, a rebase, "Update branch"), so what merges is what
// was approved. Agents never tick it (the shared rules and pr-template/hook.ts
// say so). A bot's PR (Dependabot's, a `bot/*` branch) has no such box: it
// passes with auto-merge off, and fails with it on, since the owner's name on
// its auto-merge (enable.ts and the sync turn it on with the owner's
// BOT_PR_TOKEN) accepts nothing. Visual review alone decides whether a screen
// changed; whether the description has the shared shape is the description
// check's job (pr-template/check-body.ts), never read here. The box is read
// here, not in the description check, because only this status knows which
// screens changed and runs again when the description is edited.
//
// Each result has a fingerprint, a short hash of what changed (the screens'
// names and their "after" pictures), and the time it was first shown. Both
// ride at the end of the description, `[vr:<hash>@<epoch>]`, because the
// status is the one record a PR can't edit: a later run reads them back
// (readMark) to keep a result's first-shown time across new heads that show the same
// result, such as "Update branch". GitHub cuts a status description at 140
// characters, so every description here stays within that.

import { createHash } from 'node:crypto';

/** GitHub's limit on a commit status's description. */
export const MAX_DESCRIPTION = 140;
/** The status's name: the required check. */
export const CONTEXT = 'Visual changes';

/** What the comparison found for the head. */
export type Result =
  | { kind: 'compared'; screens: number; fingerprint: string; tall?: string[]; noPhone?: string[] }
  | { kind: 'no-shots' }
  | { kind: 'job-failed'; job: string }
  | { kind: 'waiting'; base: string }
  | { kind: 'no-reference'; base: string; workflow: string };

/**
 * What the coverage check asks of a PR (visual-coverage/gate.ts): a feature
 * without a GIF, or new exceptions to the crawl, the owner has not approved.
 */
export type Coverage = {
  /** the failure to show, or null when everything the PR needs is approved */
  blocked: string | null;
  /** the success line for what it needs: "GIF in place" */
  what: string;
  /** a short hash of what it needs, so the head's mark says it was looked at */
  hash: string;
};

/** The PR, as the rule reads it. */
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
 * The fingerprint of a result: the first 8 hex digits of a SHA-256 over
 * each changed screen's name and its "after" picture's hash (empty for a
 * screen that's gone), in name order. The same changes give the same
 * fingerprint, whatever order they come in.
 *
 * @param changes `after`: the picture's SHA-256 in hex, or '' for a removed
 *   screen
 */
export function fingerprint(changes: { name: string; after: string }[]) {
  const lines = changes
    .map(({ name, after }) => `${name}\t${after}`)
    .sort()
    .join('\n');
  return createHash('sha256').update(lines).digest('hex').slice(0, 8);
}

/**
 * The mark a description ends with, for a result with a fingerprint.
 *
 * @param hash
 * @param shown epoch seconds
 */
export function mark(hash: string, shown: number) {
  return `[vr:${hash}@${Math.floor(shown)}]`;
}

/**
 * The fingerprint and first-shown time a description ends with, or null.
 * The description is read back from GitHub, so anything else is null.
 */
export function readMark(
  description: string | null | undefined,
): { hash: string; shown: number } | null {
  const m = /\[vr:([0-9a-f]{8})@(\d{1,12})\]$/.exec(description ?? '');
  return m ? { hash: m[1], shown: Number(m[2]) } : null;
}

/** The Screens approved box: ticked, open, or not in the description. */
export type Approval = 'ticked' | 'open' | 'missing';

/**
 * A box line: a list item, `[ ]` or `[x]`, then "Screens approved", after the template's
 * `**You:**` if it has one. The box's own `[x]` is group 1.
 */
function approvalBox(): RegExp {
  return /^([ \t>]*(?:[-*+]|\d+[.)])[ \t]+\[)([ xX])(\][ \t]+(?:[*_]*you:[*_]*[ \t]*)?[*_]*screens approved\b)/gim;
}

/**
 * The text with every HTML comment and code fence blanked out, each character
 * but a newline a space, so a match's position is the same in the text itself.
 * A comment is cut at its first `-->`; one never closed hides the rest, as GitHub shows it
 * (found with indexOf, not a regexp, which CodeQL flags as incomplete sanitization).
 */
export function blanked(text: string) {
  const blank = (s: string) => s.replace(/[^\n]/g, ' ');
  let out = '';
  let from = 0;
  for (;;) {
    const open = text.indexOf('<!--', from);
    if (open === -1) {
      out += text.slice(from);
      break;
    }
    out += text.slice(from, open);
    const close = text.indexOf('-->', open + 4);
    if (close === -1) {
      out += blank(text.slice(open));
      break;
    }
    out += blank(text.slice(open, close + 3));
    from = close + 3;
  }
  return out.replace(/```[\s\S]*?```/g, blank);
}

/**
 * Every box only the owner ticks: Screens approved, New exceptions approved
 * and No GIF needed (visual-coverage/gate.ts, gif-check.ts). The box's own
 * `[x]` is group 2.
 */
function ownerBox(): RegExp {
  return /^([ \t>]*(?:[-*+]|\d+[.)])[ \t]+\[)([ xX])(\][ \t]+(?:[*_]*you:[*_]*[ \t]*)?[*_]*(?:screens approved|new exceptions approved|no gif needed)\b)/gim;
}

/** Where each Screens approved box's mark is, and whether it's ticked. */
function boxes(body: string) {
  return [...blanked(body).matchAll(approvalBox())].map((m) => ({
    at: m.index + m[1].length,
    ticked: m[2] !== ' ',
  }));
}

/**
 * Whether the description's Checklist has its Screens approved box ticked. A box in an
 * HTML comment or a code fence, such as the template's own advice, doesn't count. Several boxes
 * count as ticked only when all are.
 */
export function approvalOf(body: string | null | undefined): Approval {
  const found = boxes(body ?? '');
  if (found.length === 0) return 'missing';
  return found.every((b) => b.ticked) ? 'ticked' : 'open';
}

/** Where each owner box's mark is, and whether it's ticked. */
function ownerBoxes(body: string) {
  return [...blanked(body).matchAll(ownerBox())].map((m) => ({
    at: m.index + m[1].length,
    ticked: m[2] !== ' ',
  }));
}

/** How many owner boxes (Screens approved, New exceptions approved, No GIF needed) are ticked. */
export function tickedBoxes(body: string | null | undefined) {
  return ownerBoxes(body ?? '').filter((b) => b.ticked).length;
}

/**
 * The description with every owner box open again.
 */
export function unticked(body: string) {
  let out = body;
  // an open box's mark is a space already, so writing a space there changes nothing
  for (const { at } of ownerBoxes(body)) out = `${out.slice(0, at)} ${out.slice(at + 1)}`;
  return out;
}

/** How a failed status for want of main's shots of `base` begins. */
function noReference(base: string): string {
  return `Main has no screenshots of ${base.slice(0, 7)}:`;
}

/**
 * Whether a `Visual changes` status waits on main's shots of the commit
 * `short` names: waiting for them, or failed for want of them. Main's run
 * of that commit finishing (a push, or a run by hand) settles both
 * (find.ts).
 *
 * @param st the Actions token's status, or null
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

/**
 * The status for a head.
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
  switch (result.kind) {
    case 'waiting':
      return {
        state: 'pending',
        description: `Waiting for main's screenshots of ${result.base.slice(0, 7)}`,
      };
    case 'no-reference':
      return {
        state: 'failure',
        // A run by hand of the screenshot workflow on main makes them as a
        // push run does (review.ts's reference), so it's the fix even where
        // no push run exists to re-run; but it runs main's head, so only
        // while main is still at the base. Once it has moved on, updating
        // the branch builds the PR on a commit that has shots.
        description: clip(
          `${noReference(result.base)} run ${result.workflow} by hand (Actions → Run workflow) while main is at ${result.base.slice(0, 7)}, or update this PR's branch`,
        ),
      };
    case 'job-failed':
      return {
        state: 'failure',
        description: clip(`No screenshots: ${result.job} failed`),
      };
  }
  if (result.kind === 'compared' && result.tall?.length) {
    // A capture of a whole scrolling page (ci#247): never a screen anyone reviews.
    const [first, ...rest] = result.tall;
    return {
      state: 'failure',
      description: clip(
        `${first.split('/').pop()}${rest.length ? ` and ${rest.length} more are` : ' is'} taller than one screen: capture one screen, not the whole page`,
      ),
    };
  }
  if (result.kind === 'compared' && result.noPhone?.length) {
    // A new screen shot on a desktop only (ci#257): the phone is shown first, so it is never left out.
    const [first, ...rest] = result.noPhone;
    return {
      state: 'failure',
      description: clip(
        `No phone shot of ${first}${rest.length ? ` and ${rest.length} more new screens` : ''}: take each new screen on a phone too`,
      ),
    };
  }
  const cov = pull.bot ? undefined : pull.coverage;
  const changed = result.kind === 'compared' && result.screens > 0 ? result : null;
  if (!changed && !cov) {
    return {
      state: 'success',
      description: result.kind === 'no-shots' ? 'No screens taken' : 'No visual changes',
    };
  }
  // with no changed screen the check's own hash marks the head, and it asks something
  const tag = ` ${mark(changed ? changed.fingerprint : (cov as Coverage).hash, shown)}`;
  if (changed) {
    const n = screens(changed.screens);
    if (pull.bot) {
      if (!pull.autoMerge)
        return { state: 'success', description: `${n} changed: see the table${tag}` };
      return {
        state: 'failure',
        description: `${n} changed, and this PR merges itself. Turn auto-merge off to look${tag}`,
      };
    }
    if (pull.approval !== 'ticked') {
      return {
        state: 'failure',
        description:
          pull.approval === 'open'
            ? `${n} changed: tick "Screens approved" in the Checklist once you've looked at them${tag}`
            : `${n} changed: add the "Screens approved" box to the Checklist${tag}`,
      };
    }
  }
  if (cov?.blocked) {
    return {
      state: 'failure',
      description: `${clip(cov.blocked, MAX_DESCRIPTION - tag.length)}${tag}`,
    };
  }
  const what = cov ? `${cov.what}` : '';
  return {
    state: 'success',
    description: changed
      ? `${screens(changed.screens)} changed, approved${what ? `; ${what}` : ''}${tag}`
      : `${what}${tag}`,
  };
}

/**
 * A description cut to fit, for one that holds text from elsewhere (a job's
 * name).
 */
function clip(text: string, max: number = MAX_DESCRIPTION) {
  return text.length <= max ? text : `${text.slice(0, max - 1)}…`;
}

/**
 * Whether this result's first-shown time carries over from the previous
 * status: the same fingerprint keeps its time (the mark's time);
 * anything else is shown now.
 *
 * @param hash this result's fingerprint
 * @param previous the previous status's description
 * @param now epoch seconds
 */
export function shownAt(hash: string, previous: string | null | undefined, now: number) {
  const before = readMark(previous);
  return before && before.hash === hash ? before.shown : now;
}
