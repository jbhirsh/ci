// What the `Visual changes` commit status says (ci#64): the rule that lets a
// PR whose screens changed merge when a person will see them, and stops one
// that merges itself. Pure: the facts come in, a state and a description go
// out. review.ts gathers the facts and posts the status.
//
// A changed screen blocks only a PR that merges itself:
//   - auto-merge off: a person merges, so a person sees the table: success;
//   - auto-merge on, on a bot's PR (Dependabot's, a `bot/*` branch), or
//     turned on by anyone but the owner: failure, until it's turned off.
//     On a bot's PR the owner's name accepts nothing: enable.ts and the
//     sync turn it on with the owner's BOT_PR_TOKEN;
//   - auto-merge turned on by the owner, on the owner's own PR, after this
//     result was first shown: the owner accepted it: success;
//   - turned on before that: failure, until it's turned off and on again.
// A changed screen also needs the owner's review page (ci#223): on a PR that
// isn't a bot's, the status fails until the description has a line that says
// "screens review" and links a Claude artifact (hasReviewPage), the page of
// the finished screens beside the approved mockups. It sits here, not in the
// description check, because only this status knows which screens changed
// and runs again when the description is edited. A bot's PR has no such
// page, so it's exempt (Dependabot's and `bot/` branches too). Visual
// review alone decides whether a screen changed; whether the description
// has the shared shape is the description check's job
// (pr-template/check-body.ts), never read here.
//
// Each result has a fingerprint, a short hash of what changed (the screens'
// names and their "after" pictures), and the time it was first shown. Both
// ride at the end of the description, `[vr:<hash>@<epoch>]`, because the
// status is the one record a PR can't edit: a later run reads them back
// (readMark) to keep an acceptance across new heads that show the same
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

/** The PR, as the rule reads it. */
export type Pull = {
  /** its author's login */
  author: string;
  /** a bot's PR: its author is a bot, or its branch is `bot/*` */
  bot: boolean;
  /** who turned auto-merge on and when (epoch seconds), or null when it's off */
  autoMerge: { by: string; at: number } | null;
  /** the description has the screens review line (hasReviewPage) */
  reviewPage: boolean;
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

/** A link to a Claude artifact, as the app and the Artifact tool give it. */
const ARTIFACT_LINK = /(?:^|[\s(<[])https:\/\/claude\.ai\/(?:code\/)?artifact\/[\w-]+/;
/**
 * `(compare <12 hex>)`: the hash visual-review/mock-check/cli.ts prints when every pair passes.
 * Only its form is checked here: CI can't tell a printed hash from a typed one.
 */
const COMPARE_HASH = /\(compare [0-9a-f]{12}\)/;
/** A line that opens with the words, checked or plain, never an unchecked box. */
const REVIEW_WORDS = /^[\s>*_-]*(?:\[[xX]\]\s*)?[*_]*screens?[ -]review\b/i;

/**
 * The text without its HTML comments, each cut at its first `-->`; one never
 * closed hides the rest, as GitHub shows it. Found with indexOf, not a
 * regexp: a replace would leave `<!<!---->--` joined into a new comment, which
 * CodeQL flags as incomplete sanitization.
 */
function withoutComments(text: string) {
  let out = '';
  let from = 0;
  for (;;) {
    const open = text.indexOf('<!--', from);
    if (open === -1) return out + text.slice(from);
    out += text.slice(from, open);
    const close = text.indexOf('-->', open + 4);
    if (close === -1) return out;
    from = close + 3;
  }
}

/**
 * Whether a description has the screens review line (ci#223): one line that
 * opens with "screens review" (after a bullet or a ticked box, never an
 * unchecked one) and links a Claude artifact, outside any HTML comment or
 * code fence, so the template's own advice can't pass it, and ends in `(compare <hash>)`,
 * which only a passing run of mock-check prints (ci#243). The wording keeps
 * the plan's own review page, also a claude.ai link, from passing by
 * accident; whether the page shows what it should is the owner's review,
 * not CI's.
 */
export function hasReviewPage(body: string | null | undefined) {
  return withoutComments(body ?? '')
    .replace(/```[\s\S]*?```/g, '')
    .split('\n')
    .some((line) => REVIEW_WORDS.test(line) && ARTIFACT_LINK.test(line) && COMPARE_HASH.test(line));
}

/** How a failed status for want of main's shots of `base` begins. */
const noReference = (base: string) => `Main has no screenshots of ${base.slice(0, 7)}:`;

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
const screens = (n: number) => `${n} screen${n === 1 ? '' : 's'}`;

/**
 * The status for a head.
 */
export function status({
  result,
  pull,
  owner,
  shown,
}: {
  result: Result;
  pull: Pull;
  /** the repository owner's login */
  owner: string;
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
    case 'no-shots':
    case 'compared':
      break;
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
  if (result.kind === 'no-shots' || result.screens === 0) {
    return {
      state: 'success',
      description: result.kind === 'no-shots' ? 'No screens taken' : 'No visual changes',
    };
  }
  const n = screens(result.screens);
  const tag = ` ${mark(result.fingerprint, shown)}`;
  if (!pull.bot && !pull.reviewPage) {
    return {
      state: 'failure',
      description: `${n} changed: add "Screens review: <link> (compare <hash>)", the hash from mock-check${tag}`,
    };
  }
  const am = pull.autoMerge;
  if (!am) return { state: 'success', description: `${n} changed: see the table${tag}` };
  const ownersOwn = !pull.bot && pull.author === owner && am.by === owner;
  if (!ownersOwn) {
    return {
      state: 'failure',
      description: `${n} changed, and this PR merges itself. Turn auto-merge off to look${tag}`,
    };
  }
  // A tie counts as before: the owner can't have seen a table posted in
  // the same second.
  if (am.at > shown) {
    return {
      state: 'success',
      description: `${n} changed, accepted by turning on auto-merge${tag}`,
    };
  }
  return {
    state: 'failure',
    description: `${n} changed since auto-merge was turned on: turn it off and on to accept${tag}`,
  };
}

/**
 * A description cut to fit, for one that holds text from elsewhere (a job's
 * name).
 */
function clip(text: string) {
  return text.length <= MAX_DESCRIPTION ? text : `${text.slice(0, MAX_DESCRIPTION - 1)}…`;
}

/**
 * Whether this result's first-shown time carries over from the previous
 * status: the same fingerprint keeps its time (and so any acceptance);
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
