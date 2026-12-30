// Fills each change in a PR's description (ci#79). Authors place `<!-- pr-changes:change:N -->`
// pairs; each gets commit N's title and files dropdown. The author writes only why.
//
// Line counts are pictures (counts.ts). `pair` keeps this module pure: commits and a description
// in, a description out. run.ts does GitHub.

import { createHash } from 'node:crypto';
import { blocksFor } from '../lib/blocks.ts';
import { must, present } from '../lib/must.ts';

export const blocks = blocksFor('pr-changes', {
  named: 'a change numbered',
  where: 'a PR description',
});

/** A description longer than this has its file lists left out (GitHub's limit is 65,536). */
export const BUDGET = 60_000;

/** Another tool's marker, which a placed slot must not hold. */
const ANY_MARKER = /<!-- \/?[a-z][a-z0-9-]*:[^\s<>]+ -->/;

/** One commit of the PR. */
export type Commit = {
  sha: string;
  subject: string;
  files: { path: string; added: number; removed: number }[];
};

/**
 * Where the PR's diff of a file is, by GitHub's anchor for its path.
 */
export const anchor = (path: string) => `#diff-${createHash('sha256').update(path).digest('hex')}`;

/**
 * Bidi controls and zero-width characters: they'd reorder or hide text, or break closing bold.
 */
const INVISIBLE = /[\u200b-\u200f\u202a-\u202e\u2060-\u2064\u2066-\u2069\ufeff]/g;

/**
 * Text safe as one line of Markdown: nothing in it makes a tag, link, emphasis, table cell or
 * mention.
 */
export function escape(text: string) {
  return (
    text
      .replace(INVISIBLE, '')
      .replace(/[\r\n]+/g, ' ')
      .replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' })[c] ?? c)
      .replace(/[\\`*_[\]|~$]/g, (c) => `\\${c}`)
      // A zero-width space after what makes a mention, an issue reference or a link.
      .replace(/[@#]/g, (c) => `${c}\u200b`)
      .replace(/:\/\//g, ':\u200b//')
      // `www.` makes a link on its own, without a scheme.
      .replace(/www\./gi, (m) => `${m.slice(0, 3)}\u200b.`)
  );
}

/**
 * A path as inline code: fenced by more backticks than it holds.
 */
function code(path: string) {
  // No `<`, so a path can't hold a marker that would make its own slot look torn.
  const clean = path.replace(/[\r\n]+/g, ' ').replace(/</g, '‹');
  const longest = Math.max(0, ...(clean.match(/`+/g) ?? []).map((run) => run.length));
  const fence = '`'.repeat(longest + 1);
  return `${fence}${clean.startsWith('`') || clean.endsWith('`') ? ` ${clean} ` : clean}${fence}`;
}

const count = (n: number, noun: string) => `${n} ${noun}${n === 1 ? '' : 's'}`;

/**
 * The steps a long description drops through, best first. `full` has pictures everywhere. `titles`
 * has plain counts on file lines. `totals` is a plain line with no file lists.
 */
export type Level = 'full' | 'titles' | 'totals';
export const LEVELS = ['full', 'titles', 'totals'] as const;

/** A pair's markup: given the added and removed counts. */
export type Pair = (added: number, removed: number) => string;

/** The plain text of a pair, for a pair with no picture. */
export const plain = (added: number, removed: number) => `+${added} −${removed}`;

/**
 * What goes between a slot's markers for one commit.
 *
 * @param commit
 * @param options `n` is the change number. `pair` builds markup (default plain); `level` detail
 *   (default `full`).
 */
export function renderChange(
  commit: Commit,
  {
    repo,
    number,
    n,
    level = 'full',
    pair = plain,
  }: { repo: string; number: number; n: number; level?: Level; pair?: Pair },
): string {
  const added = commit.files.reduce((sum, f) => sum + f.added, 0);
  const removed = commit.files.reduce((sum, f) => sum + f.removed, 0);
  // A stranger's text: trimmed, escaped, never empty. A space inside the bold's closing `**`, or
  // nothing between the stars, makes GitHub show them.
  const subject = escape(commit.subject.replace(INVISIBLE, '').trim()) || '(no subject)';
  const line = `**${n}. ${subject}** [\`${commit.sha.slice(0, 7)}\`](https://github.com/${repo}/commit/${commit.sha})`;
  if (commit.files.length === 0) return line;
  const label = count(commit.files.length, 'file');
  if (level === 'totals') return [line, '', `${label} changed ${plain(added, removed)}`].join('\n');
  const onFile = level === 'full' ? pair : plain;
  return [
    line,
    '',
    `<details><summary>${label} changed ${pair(added, removed)}</summary>`,
    '',
    ...commit.files.map(
      (f) =>
        `- [${code(f.path)}](https://github.com/${repo}/pull/${number}/files${anchor(f.path)}) ${onFile(f.added, f.removed)}`,
    ),
    '',
    '</details>',
  ].join('\n');
}

/**
 * Spans where a marker doesn't count: a code fence, or another tool's block (describe rewrites it,
 * wiping a slot).
 */
export function shielded(body: string): { from: number; to: number }[] {
  const out: { from: number; to: number }[] = [];
  let open = -1;
  let fence = '';
  let at = 0;
  for (const line of body.split('\n')) {
    const m = /^ {0,3}(`{3,}|~{3,})/.exec(line);
    if (m && open === -1) {
      open = at;
      fence = must(m[1]).charAt(0);
    } else if (m && must(m[1])[0] === fence) {
      out.push({ from: open, to: at + line.length });
      open = -1;
    }
    at += line.length + 1;
  }
  if (open !== -1) out.push({ from: open, to: body.length });
  for (const m of body.matchAll(/<!-- ([a-z][a-z0-9-]*):([^\s<>]+) -->/g)) {
    if (m[1] === 'pr-changes') continue;
    const end = `<!-- /${m[1]}:${m[2]} -->`;
    const to = body.indexOf(end, m.index);
    if (to !== -1) out.push({ from: m.index, to: to + end.length });
  }
  return out;
}

/**
 * Where this tool's block is, outside any code fence: an example showing the markers isn't a block.
 */
export function ownBlock(body: string, key: string): { from: number; to: number } | null {
  const at = blocks.find(body, key);
  if (!at) return null;
  return shielded(body).some((r) => r.from <= at.from && at.to <= r.to) ? null : at;
}

/**
 * The description with this tool's block set to `text`, in place or appended. A fenced example is
 * left alone.
 */
export function putBlock(body: string, key: string, text: string) {
  const { start, end } = blocks.markers(key);
  const marked = `${start}\n${text}\n${end}`;
  const at = ownBlock(body, key);
  if (at) return body.slice(0, at.from) + marked + body.slice(at.to);
  return body.trimEnd() ? `${body.trimEnd()}\n\n${marked}\n` : `${marked}\n`;
}

/**
 * The description without a block of this tool, nor the blank line that kept
 * it apart from what came before.
 */
export function dropBlock(body: string, key: string) {
  const at = ownBlock(body, key);
  if (!at) return body;
  const head = body.slice(0, at.from).trimEnd();
  const tail = body.slice(at.to).replace(/^\n+/, '');
  return head && tail ? `${head}\n\n${tail}` : head || tail;
}

/**
 * Placed change slot numbers, in order: clean single pairs, outside fences and tool blocks, no
 * inner markers.
 */
export function placed(body: string): number[] {
  const keys = blocks.keys(body).filter((key) => /^change:[1-9]\d*$/.test(key));
  const covered = shielded(body);
  return [...new Set(keys)]
    .filter((key) => {
      const { start, end } = blocks.markers(key);
      if (body.split(start).length !== 2 || body.split(end).length !== 2) return false;
      const at = present(blocks.find(body, key)); // `keys` names only blocks that are there
      if (covered.some((r) => r.from <= at.from && at.to <= r.to)) return false;
      return !ANY_MARKER.test(body.slice(at.from + start.length, at.to - end.length));
    })
    .map((key) => Number(key.slice('change:'.length)))
    .sort((a, b) => a - b);
}

/**
 * Whether the slots and the commits match: one slot per commit, numbered from 1.
 */
const matches = (slots: readonly number[], commits: number) =>
  slots.length === commits && slots.every((n, i) => n === i + 1);

/**
 * The description with each placed slot written by `text`.
 */
const writeAll = (body: string, slots: readonly number[], text: (n: number) => string) =>
  slots.reduce((acc, n) => blocks.write(acc, `change:${n}`, text(n)), body);

/**
 * The best level at which filled slots fit BUDGET with `reserve` to spare (the uploaded pictures'
 * index), or null.
 *
 * @param body
 * @param commits
 * @param where
 * @param options `pair` should make the longest markup, so the choice holds
 *   whatever links come
 */
export function chooseLevel(
  body: string,
  commits: readonly Commit[],
  where: { repo: string; number: number },
  { pair, reserve = 0 }: { pair: Pair; reserve?: number },
): Level | null {
  const slots = placed(body);
  if (!matches(slots, commits.length)) return null;
  for (const level of LEVELS) {
    const out = writeAll(body, slots, (n) => renderChange(must(commits[n - 1]), { ...where, n, level, pair }));
    if (out.length + (level === 'totals' ? 0 : reserve) <= BUDGET) return level;
  }
  return null;
}

/**
 * The description with placed slots filled.
 *
 * @param body
 * @param commits the PR's non-bot commits, oldest first
 * @param where
 * @param options `pair` builds markup (default plain); `level` defaults to best fit
 * @returns `problem`: null or the failure, shown in slots (body unchanged if too long)
 */
export function fill(
  body: string,
  commits: readonly Commit[],
  where: { repo: string; number: number },
  { level, pair = plain, reserve = 0 }: { level?: Level; pair?: Pair; reserve?: number } = {},
): { body: string; problem: string | null } {
  const slots = placed(body);
  if (slots.length === 0) return { body, problem: null };
  // By position: the nth non-bot, non-merge commit fills slot n. On a count mismatch every slot
  // warns. Slots are never appended. Same inputs, same output. Older `### N.` headings stay the
  // author's.
  if (!matches(slots, commits.length)) {
    const problem = `the description places change slots ${slots.join(', ')} for ${count(commits.length, 'commit')}: put one slot per commit, numbered from 1, so the nth commit goes under the nth change`;
    return { body: writeAll(body, slots, () => `> ⚠️ **pr-changes:** ${problem}.`), problem };
  }
  const chosen = level ?? chooseLevel(body, commits, where, { pair, reserve });
  if (chosen === null) {
    return {
      body,
      problem: `the description would be over ${BUDGET} characters even with plain totals only: too long to write`,
    };
  }
  const out = writeAll(body, slots, (n) => renderChange(must(commits[n - 1]), { ...where, n, level: chosen, pair }));
  return { body: out, problem: null };
}
