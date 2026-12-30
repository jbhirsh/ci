// The bots' sections in a PR or issue description (ci#64, ci#144), today
// visual-review's table. place() writes them between `<!-- describe:<bot> -->`
// markers and into authors' slots, with the Actions token, so no workflow
// starts. It re-reads before writing, as GitHub has no conditional edit.

import { blocksFor } from '../lib/blocks.ts';
import { must } from '../lib/must.ts';

/** The first line of an upload comment, for a bot and a commit. */
export const uploadMarker = (bot: string, sha: string) => `<!-- describe-upload:${bot}:${sha} -->`;
/** Where the finished section starts in an upload comment. */
export const SECTION = '<!-- describe-section -->';
/** The sections' markers in the description. */
export const blocks = blocksFor('describe', { named: 'a bot named', where: 'a description' });
/** How many times a write is worked out again when the description moved. */
const ATTEMPTS = 3;

/** What a part key may name: letters, digits, `.`, `_`, `-`, no `--`; blocks.ts must take it. */
export const isScreenState = (state: string) => /^[A-Za-z0-9._-]+$/.test(state) && !state.includes('--');
/** The line that starts a part in an upload's section. */
export const partMarker = (key: string) => `<!-- describe-part:${key} -->`;
const PART = /^<!-- describe-part:([^\s<>]+) -->$/;

/** A part key's kind and screen state, or null when unknown. */
function parseKey(key: string): { kind: string; state?: string } | null {
  if (['head', 'rest', 'big', 'minor', 'header:big', 'header:minor'].includes(key)) {
    return { kind: key };
  }
  if (key === 'fold:open' || key === 'fold:closed') return { kind: key };
  const m = /^(screen|big|minor):(.+)/.exec(key);
  return m && isScreenState(must(m[2])) ? { kind: must(m[1]), state: m[2] } : null;
}

/**
 * The key a line starts a part with, or null when it isn't a part line.
 */
function partKey(line: string) {
  const m = PART.exec(line.trimEnd());
  return m && parseKey(must(m[1])) ? must(m[1]) : null;
}

/** Any tool's block marker (lib/blocks.ts): `<!-- prefix:key -->` or `<!-- /prefix:key -->`. */
const ANY_MARKER = /<!-- \/?[a-z][a-z0-9-]*:[^\s<>]+ -->/;

const UPLOAD = /^<!-- describe-upload:([a-z][a-z0-9-]{0,39}):([0-9a-f]{40}) -->/;
const ATTACHMENT = /^https:\/\/github\.com\/user-attachments\/assets\/[0-9a-f-]{8,64}$/;
/** A commit's page: a section may link the commit it was compared with. */
const COMMIT = /^https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/commit\/[0-9a-f]{40}$/;

/** A comment, as far as this reads it. */
export type Comment = {
  id: number;
  node_id: string;
  body?: string | null;
  user?: { login?: string } | null;
};

/** An upload comment that counts. */
export type Upload = { id: number; nodeId: string; bot: string; sha: string; section: string };

/**
 * Every link or picture source in a section.
 */
function urlsIn(text: string) {
  return [
    ...[...text.matchAll(/\]\(([^)\s]*)/g)].map((m) => m[1]),
    ...[...text.matchAll(/\b(?:src|href)="([^"]*)"/g)].map((m) => m[1]),
    ...[...text.matchAll(/https?:\/\/[^\s"'<>)]+/g)].map((m) => m[0]),
  ];
}

// Reads pre-ci#144 upload comments, for the visual review fallback. One counts only if
// BOT_PR_TOKEN's account wrote it, it starts with `<!-- describe-upload:<bot>:<sha> -->`, and links only
// GitHub attachments and commits.

/**
 * The upload a comment is, or null when it doesn't count.
 *
 * @param comment
 * @param login BOT_PR_TOKEN's account
 */
export function parseUpload(comment: Comment, login: string): Upload | null {
  if (comment.user?.login !== login) return null;
  const body = comment.body ?? '';
  const m = UPLOAD.exec(body);
  if (!m) return null;
  const at = body.indexOf(SECTION);
  if (at === -1) return null;
  const section = body.slice(at + SECTION.length).trim();
  // A marker inside would cut the block short or start another. The part
  // lines are the one thing of ours a section may hold.
  const plain = section
    .split('\n')
    .filter((line) => partKey(line) === null)
    .join('\n');
  if (plain.includes('<!-- describe') || plain.includes('<!-- /describe')) return null;
  if (!urlsIn(section).every((url) => ATTACHMENT.test(must(url)) || COMMIT.test(must(url)))) return null;
  return { id: comment.id, nodeId: comment.node_id, bot: must(m[1]), sha: must(m[2]), section };
}

type Part = { key: string; kind: string; state?: string; text: string };

/**
 * A section's parts, in order, or none when it has no part line.
 */
function partsOf(section: string): Part[] {
  const parts: { key: string; kind: string; state?: string; lines: string[] }[] = [];
  let any = false;
  for (const line of section.split('\n')) {
    const key = partKey(line);
    if (key !== null) {
      any = true;
      const { kind, state } = parseKey(must(key)) as { kind: string; state?: string };
      // A part named twice reads as two, and a slot takes both.
      parts.push({ key, kind, state, lines: [] });
    } else if (parts.length > 0) must(parts[parts.length - 1]).lines.push(line);
    else parts.push({ key: 'rest', kind: 'rest', lines: [line] });
  }
  if (!any) return [];
  return parts.map(({ key, kind, state, lines }) => ({
    key,
    kind,
    state,
    text: lines.join('\n').trim(),
  }));
}

/**
 * States with a counting slot: a clean pair with no markers between. Doubled, nested, torn, overlapping or
 * block-wrapping slots stay as authored.
 */
export function placedSlots(body: string, bot: string): Set<string> {
  const marks = [...body.matchAll(/<!-- (\/?)describe:([^\s<>:]+)(?::([^\s<>]+))? -->/g)]
    .filter((m) => m[2] === bot)
    .map((m) => ({
      end: m[1] === '/',
      state: m[3],
      from: m.index,
      to: m.index + m[0].length,
    }));
  const placed: Set<string> = new Set();
  marks.forEach((mark, i) => {
    const { state } = mark;
    if (mark.end || state === undefined || !isScreenState(state)) return;
    const own = marks.filter((m) => m.state === state);
    const next = marks[i + 1];
    if (own.length !== 2 || !next || !next.end || next.state !== state) return;
    if (!ANY_MARKER.test(body.slice(mark.to, next.from))) placed.add(state);
  });
  return placed;
}

/** A table from its header and rows. With no header part (ci#225), parts are just separated by a blank line. */
const table = (header: string, rows: string[]) =>
  rows.length === 0 ? '' : header ? `${header}\n${rows.join('\n')}` : rows.join('\n\n');

/**
 * The description with one bot's section in it.
 */
function writeSection(body: string, bot: string, section: string) {
  const parts = partsOf(section);
  const has = (kind: string) => parts.find((p) => p.kind === kind)?.text ?? '';
  // Empty the block first, then read slots, or writing could destroy a marker
  // and change the next run.
  let out = blocks.write(body, bot, '');
  const slots = placedSlots(out, bot);
  /** Parts whole screens (ci#225) have no header; an older section's rows are by state, as they were. */
  const whole = !has('header:big') && !has('header:minor');
  const base = (state: string) => state.replace(/-(dark|light)$/i, '');
  /** The first slot of a screen's variants (`home-dark`, `home-light`): it alone takes the screen's part. */
  const firstOf = (slot: string) => [...slots].find((x) => base(x) === base(slot)) === slot;
  /** A slot named `home-dark` or `home-light` takes `home`'s part too, unless `home` has a slot of its own. */
  const owns = (slot: string, p: { state?: string }) =>
    p.state === slot || (whole && p.state === base(slot) && !slots.has(base(slot)) && firstOf(slot));
  const slotOf = (state: string | undefined) =>
    state !== undefined && (slots.has(state) || (whole && (slots.has(`${state}-dark`) || slots.has(`${state}-light`))));
  for (const state of slots) {
    const mine = tables(parts, (p) => owns(state, p));
    const text = [
      ...parts.filter((p) => p.kind === 'screen' && owns(state, p)).map((p) => p.text),
      mine.big,
      mine.minor,
    ];
    out = blocks.write(out, `${bot}:${state}`, text.filter(Boolean).join('\n\n'));
  }
  if (parts.length === 0) return blocks.write(out, bot, section);
  const left = tables(parts, (p) => !slotOf(p.state));
  // What's left for the bot's block: the heading and the rows no slot took.
  // With slots in the description, say they're waiting for a place.
  const waiting = slots.size > 0 && (left.big || left.minor) ? '_Not placed under a change yet._' : '';
  const own = parts
    .filter((p) => ['head', 'rest'].includes(p.kind) || (p.kind === 'screen' && !slotOf(p.state)))
    .map((p) => p.text);
  return blocks.write(out, bot, [...own, waiting, left.big, minorFold(parts, left)].filter(Boolean).join('\n\n'));
}

/** The minor screens left over, under their fold when the section has one. */
function minorFold(parts: Part[], { minor, minorScreens }: { minor: string; minorScreens: number }) {
  const fold = parts.find((p) => p.kind === 'fold:open' || p.kind === 'fold:closed');
  if (!fold) return minor;
  if (!parts.some((p) => p.kind === 'minor')) return `${fold.text}: none`;
  if (!minor) return minor;
  const open = fold.kind === 'fold:open' ? ' open' : '';
  const count = `${minorScreens} screen${minorScreens === 1 ? '' : 's'}`;
  return `<details${open}><summary>${fold.text}: ${count}</summary>\n\n${minor}\n\n</details>`;
}

/** The tables of one screen, or of the screens no slot took. */
function tables(parts: Part[], takes: (p: { state?: string }) => boolean) {
  const has = (kind: string) => parts.find((p) => p.kind === kind)?.text ?? '';
  const of = (kind: string) => parts.filter((p) => p.kind === kind && takes(p));
  return {
    big: table(
      has('header:big'),
      of('big').map((p) => p.text),
    ),
    minor: table(
      has('header:minor'),
      of('minor').map((p) => p.text),
    ),
    // A screen's rows (its sizes) are one screen; a part with no state holds
    // one screen a row.
    minorScreens: of('minor').reduce(
      (n, p) => n + (p.state === undefined && has('header:minor') ? p.text.split('\n').length : 1),
      0,
    ),
  };
}

/**
 * The description with each bot's section in it.
 *
 * @param body
 * @param sections by bot
 */
export function withSections(body: string, sections: ReadonlyMap<string, { section: string }>) {
  let out = body;
  for (const bot of [...sections.keys()].sort()) {
    out = writeSection(out, bot, (sections.get(bot) as { section: string }).section);
  }
  return out;
}

/** What place needs from GitHub. */
export type Io = {
  /** the description, read now */
  body: () => string;
  /** sets it (the Actions token) */
  write: (body: string) => void;
  log: (line: string) => void;
};

// A section may have parts (ci#80, ci#87, ci#225) behind `<!-- describe-part:<key> -->` lines, which never
// reach the description. An author's `<!-- describe:<bot>:<state> -->` slot takes that state's part; the rest
// go in the bot's block, so nothing is lost.

/**
 * Writes a bot's section into the description, each part in its slot.
 * Returns whether the description changed.
 *
 * @param io
 * @param bot
 * @param section
 * @param tidy applied to the description as read,
 *   before the section goes in (attach.ts drops what gh appended)
 */
export function place(io: Io, bot: string, section: string, tidy: (body: string) => string = (body) => body) {
  const sections = new Map([[bot, { section }]]);
  for (let attempt = 1; ; attempt++) {
    const before = io.body();
    const after = withSections(tidy(before), sections);
    if (after === before) {
      io.log(`describe: ${bot}'s section already up to date`);
      return false;
    }
    // Read again just before writing: an edit meanwhile is worked in.
    if (io.body() !== before) {
      if (attempt >= ATTEMPTS) {
        throw new Error(
          `the description kept changing while describe wrote it (${ATTEMPTS} tries): run this job again`,
        );
      }
      continue;
    }
    io.write(after);
    io.log(`describe: ${bot}'s section written`);
    return true;
  }
}
