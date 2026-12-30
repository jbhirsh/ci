// Publishes a PR's GIFs, from a browser (cli.ts) or CI videos (videos.ts). It
// commits them to the pictures branch, linked by SHA so later pushes can't
// change old PRs. Or it uploads them as PR attachments, between
// `<!-- pr-gif:<scenario> -->` markers.
//
// Attaching needs gh ≥ 2.99 and a person's token.

import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { attachToDescription } from '../lib/attach.ts';
import { blocksFor } from '../lib/blocks.ts';
import { commandIn, ghIn } from '../lib/gh.ts';
import type { Command } from '../lib/gh.ts';
import { must } from '../lib/must.ts';

/** Over this, a PR description may not show a GIF. */
export const GIF_WARN_BYTES = 5 * 1024 * 1024;

/** A GitHub remote's owner/name, for raw links: https, SSH, SSH aliases, or a sandbox's git proxy URL. */
export function repoFromRemote(url: string) {
  const trimmed = url.trim();
  const github = /github\.com[^/:]*[/:](?:\d+\/)?([\w.-]+\/[\w.-]+?)(?:\.git)?\/?$/.exec(trimmed);
  if (github) return github[1];
  const proxy = /^https?:\/\/(?:localhost|127\.0\.0\.1)(?::\d+)?\/(.*)$/.exec(trimmed);
  // The last two segments, without the trailing slash or `.git`.
  const tail =
    proxy &&
    must(proxy[1])
      .replace(/\/$/, '')
      .replace(/(?<=[^/])\.git$/, '');
  const named = /(?<![\w.-])[\w.-]+\/[\w.-]+$/.exec(tail ?? '');
  if (named) return named[0];
  throw new Error(`origin isn't a GitHub repository (${url}); pass --repo owner/name`);
}

/**
 * The raw link to a file on the pictures branch, fixed at one commit.
 */
export function rawUrl(repo: string, sha: string, file: string) {
  return `https://raw.githubusercontent.com/${repo}/${sha}/${file}`;
}

/**
 * A scenario's GIFs' names in its PR's folder.
 */
export function gifNames(name: string) {
  return {
    before: `${name}-before.gif`,
    after: `${name}-after.gif`,
    side: `${name}-side-by-side.gif`,
  };
}

/** One scenario's GIFs, as paths on the pictures branch, or null for one not made. */
export type Published = {
  name: string;
  before: string | null;
  after: string | null;
  sideBySide: string | null;
};

/**
 * The description table: a Before | After row per scenario, plus side-by-side GIFs, linked by SHA.
 *
 * @param repo
 * @param sha
 * @param scenarios
 * @param options width: each GIF's in the table; base: what "before" was built from
 */
export function markdownTable(
  repo: string,
  sha: string,
  scenarios: readonly Published[],
  { width = 400, base = 'main' }: { width?: number; base?: string } = {},
) {
  const img = (file: string | null, w: number) =>
    file ? `<img src="${rawUrl(repo, sha, file)}" width="${w}">` : '(none)';
  const rows: string[] = [];
  const joined = scenarios.filter((s) => s.sideBySide);
  if (joined.length > 0) {
    rows.push('| Scenario | Before / After |', '|---|---|');
    for (const s of joined) rows.push(`| ${s.name} | ${img(s.sideBySide, 2 * width)} |`);
  }
  const pairs = scenarios.filter((s) => !s.sideBySide);
  if (pairs.length > 0) {
    if (rows.length > 0) rows.push('');
    rows.push(`| Scenario | Before (\`${base}\`) | After |`, '|---|---|---|');
    for (const s of pairs) rows.push(`| ${s.name} | ${img(s.before, width)} | ${img(s.after, width)} |`);
  }
  return rows.join('\n');
}

/**
 * A GIF's size for the log, and a warning when it's too big for a PR to show.
 */
export function sizeNote(file: string, bytes: number) {
  const size = bytes >= 1024 * 1024 ? `${(bytes / 1024 / 1024).toFixed(1)} MB` : `${Math.round(bytes / 1024)} KB`;
  return bytes > GIF_WARN_BYTES
    ? `pr-gif: ${file} is ${size}, over 5 MB, which a PR may not show: record a shorter flow, a narrower one (--width) or fewer frames (--fps)`
    : `pr-gif: ${file} is ${size}`;
}

/** What a picture branch new to an app holds first: no deploys from it. */
export const BRANCH_VERCEL_JSON = '{\n  "git": { "deploymentEnabled": false }\n}\n';

/** Runs git in the app's checkout. */
export type Git = Command;

/**
 * Git in `root`, returning what it printed; a failure throws unless
 * `allowFail`.
 */
export function gitIn(root: string): Git {
  return commandIn('git', root);
}

/**
 * Commits `files` onto origin's branch tip in a scratch index, leaving the checkout alone. A new branch gets a
 * vercel.json disabling deploys.
 *
 * @param git
 * @param files
 * @param message
 * @param branch
 * @param scratch a directory for the scratch index
 */
export function commitOnTip(
  git: Git,
  files: readonly (readonly [string, string])[],
  message: string,
  branch: string,
  scratch: string,
): { commit: string; parent: string | null } {
  const fetched = git(['fetch', '-q', 'origin', `refs/heads/${branch}`], { allowFail: true });
  const parent = fetched.status === 0 ? git(['rev-parse', 'FETCH_HEAD']).stdout.trim() : null;
  const env = { ...process.env, GIT_INDEX_FILE: path.join(scratch, 'index') };
  rmSync(env.GIT_INDEX_FILE, { force: true });
  const add = (file: string) => git(['hash-object', '-w', file]).stdout.trim();
  if (parent) git(['read-tree', parent], { env });
  else {
    const vercel = path.join(scratch, 'vercel.json');
    writeFileSync(vercel, BRANCH_VERCEL_JSON);
    git(['update-index', '--add', '--cacheinfo', `100644,${add(vercel)},vercel.json`], { env });
  }
  for (const [file, local] of files) {
    git(['update-index', '--add', '--cacheinfo', `100644,${add(local)},${file}`], { env });
  }
  const tree = git(['write-tree'], { env }).stdout.trim();
  const commit = git(['commit-tree', tree, ...(parent ? ['-p', parent] : []), '-m', message]).stdout.trim();
  return { commit, parent };
}

/**
 * Commits `files` to the pictures branch and, if `push`, pushes it, in at most three tries if the branch moved.
 * Returns the SHA; unpushed, says how to push.
 */
export function publishFiles(
  git: Git,
  files: readonly (readonly [string, string])[],
  {
    message,
    branch,
    push,
    log = console.log,
  }: { message: string; branch: string; push: boolean; log?: (line: string) => void },
) {
  const scratch = mkdtempSync(path.join(tmpdir(), 'pr-gif-index-'));
  try {
    for (let attempt = 1; ; attempt += 1) {
      const { commit, parent } = commitOnTip(git, files, message, branch, scratch);
      if (!push) {
        log(`pr-gif: committed ${commit} but didn't push it: git push origin ${commit}:refs/heads/${branch}`);
        return commit;
      }
      const pushed = git(['push', '-q', 'origin', `${commit}:refs/heads/${branch}`], {
        allowFail: true,
      });
      if (pushed.status === 0) {
        log(`pr-gif: pushed ${commit.slice(0, 7)} to ${branch}`);
        return commit;
      }
      const remote = git(['ls-remote', 'origin', `refs/heads/${branch}`], {
        allowFail: true,
      }).stdout;
      const tip = remote.split(/\s/)[0] || null;
      // Only a branch that moved on is worth another go, on its new tip.
      if (tip === parent || attempt >= 3) {
        throw new Error(
          `pr-gif: pushing ${commit} to ${branch} failed (${(pushed.stderr || pushed.stdout).trim().slice(-400)}); ` +
            `push it with: git push origin ${commit}:refs/heads/${branch}`,
        );
      }
      log(`pr-gif: ${branch} moved on; adding the GIFs to its new tip…`);
    }
  } finally {
    rmSync(scratch, { recursive: true });
  }
}

/** The scenarios' blocks in a PR's description: `<!-- pr-gif:<scenario> -->`. */
const blocks = blocksFor('pr-gif', { named: 'a scenario named', where: 'a PR description' });

/**
 * A scenario's block markers.
 *
 * @param key the scenario's name: no space, `<`, `>` or `--`, which could end the comment
 */
export function blockMarkers(key: string) {
  return blocks.markers(key);
}

type Pair = { from: number; to: number; inner: string };

/**
 * Every complete marker pair, in order, as `findBlock` takes them: unclosed starts don't count, and pairs never
 * overlap.
 */
function pairsOf(body: string, key: string): Pair[] {
  const { start, end } = blockMarkers(key);
  const found: Pair[] = [];
  let limit = body.length;
  for (let from = body.lastIndexOf(start); from !== -1;) {
    const at = body.indexOf(end, from);
    if (at !== -1 && at + end.length <= limit) {
      found.push({ from, to: at + end.length, inner: body.slice(from + start.length, at) });
      limit = from;
    }
    from = from === 0 ? -1 : body.lastIndexOf(start, from - 1);
  }
  return found.reverse();
}

/** What a pair holds when an author has put it there and nothing has filled it yet. */
const EMPTY = /^[ \t\r\n]*$/;

/** `body` with the block moved into the empty pair `target`, and the automatic blocks dropped. */
function movedInto(body: string, pairs: Pair[], target: Pair, block: string) {
  const autos = pairs.filter((p) => automaticInner(p.inner));
  // From the last range to the first, so each one's place still holds.
  let out = body;
  for (const p of [...autos, target].sort((a, b) => b.from - a.from)) {
    if (p === target) {
      out = `${out.slice(0, p.from)}${block}${out.slice(p.to)}`;
    } else {
      const head = out.slice(0, p.from).trimEnd();
      const tail = out.slice(p.to).replace(/^(?:\r?\n)+/, '');
      out = head && tail ? `${head}\n\n${tail}` : head || tail;
    }
  }
  return out;
}

/**
 * Fills the author's last empty pair and removes automatic blocks. It replaces the last block or
 * appends if none is empty, a hand-attached block follows, or stray markers would interfere.
 *
 * @param body
 * @param key
 * @param block the table, without its markers
 */
export function withBlock(body: string, key: string, block: string) {
  const { start, end } = blockMarkers(key);
  const pairs = pairsOf(body, key);
  const target = pairs.findLast((p) => EMPTY.test(p.inner));
  if (target && pairs.every((p) => p.from <= target.from || automaticInner(p.inner))) {
    const whole = `${start}\n${block}\n${end}`;
    const out = movedInto(body, pairs, target, whole);
    // Removing a block can join stray markers round it into a new pair, which would read as the last.
    const last = blocks.find(out, key);
    if (last && out.slice(last.from, last.to) === whole) return out;
  }
  return blocks.write(body, key, block);
}

/** The block's span, or null: the last start an end follows, leaving unpaired markers alone. */
export function findBlock(body: string, key: string): { from: number; to: number } | null {
  return blocks.find(body, key);
}

/** The description without the scenario's block and its separating blank line. */
export function withoutBlock(body: string, key: string) {
  return blocks.remove(body, key);
}

/**
 * The names of every scenario block in the description, in order.
 */
export function blockKeys(body: string) {
  return blocks.keys(body);
}

/** A "Not updated" note at the start of a block's first line. */
const STALE = /^\*\*Not updated for [^\n]*?\.\*\* /;

/** Whether the block was attached automatically (pr-gif-attach.yml): only those may be dropped or marked. */
export function isAutomatic(body: string, key: string) {
  const found = findBlock(body, key);
  if (!found) return false;
  const { start } = blockMarkers(key);
  return automaticInner(body.slice(found.from + start.length));
}

/**
 * Whether what follows a block's start marker is an automatic block's first
 * line: "Recorded automatically at …", after any stale note.
 */
function automaticInner(text: string) {
  const line = must(text.replace(/^\r?\n/, '').split(/\r?\n/)[0]).replace(STALE, '');
  return /^Recorded automatically at `[0-9a-f]{7,40}`\./.test(line);
}

// Each block says which commit it was recorded at. Only automatic blocks are dropped or marked "Not updated",
// never ones attached by hand, though a recording replaces them. The `GIF:` alt text is what review looks
// for.

/**
 * Marks the scenario's block "Not updated" with `note`, or removes the note when null.
 *
 * @param body
 * @param key
 * @param note one line, as staleText writes it
 */
export function staleNote(body: string, key: string, note: string | null) {
  const found = findBlock(body, key);
  if (!found) return body;
  const { start } = blockMarkers(key);
  const after = found.from + start.length;
  const at = after + (/^\r?\n/.exec(body.slice(after, after + 2))?.[0].length ?? 0);
  const rest = body.slice(at, found.to).replace(STALE, '');
  return body.slice(0, at) + (note ? `${note} ` : '') + rest + body.slice(found.to);
}

/**
 * The note for a block whose scenario's later recording failed.
 *
 * @param sha the commit that recording was for
 * @param runUrl the run that failed
 */
export function staleText(sha: string, runUrl: string) {
  return `**Not updated for \`${sha.slice(0, 7)}\`: recording failed ([run](${runUrl})).**`;
}

/**
 * The line a block starts with: the commit its GIFs were recorded at.
 *
 * @param sha
 * @param options
 *   automatic: pr-gif-attach.yml's; noBefore: an automatic recording whose
 *   "before" couldn't be played (cli.ts's --before-may-fail)
 */
export function recordedLine(
  sha: string,
  { automatic = false, noBefore = false }: { automatic?: boolean; noBefore?: boolean } = {},
) {
  return (
    `Recorded ${automatic ? 'automatically ' : ''}at \`${sha.slice(0, 7)}\`.` +
    (noBefore ? " No before: main couldn't play this scenario." : '')
  );
}

/**
 * The GIFs a scenario's table shows, so the ones attached: the side-by-side
 * GIF alone when there is one.
 */
export function shownFiles(scenarios: readonly Published[]): string[] {
  return scenarios.flatMap((s) => (s.sideBySide ? [s.sideBySide] : [s.before, s.after].filter(Boolean)) as string[]);
}

/**
 * One scenario's description table, with local GIF paths for gh to upload and replace.
 *
 * @param scenario its GIFs' local paths
 * @param options base: what "before" was built from
 */
export function attachmentTable(scenario: Published, { base = 'main' }: { base?: string } = {}) {
  const { name } = scenario;
  const img = (file: string | null, what: string) => (file ? `![GIF: ${name} ${what}](./${file})` : '(none)');
  if (scenario.sideBySide) {
    return [
      '| Scenario | Before / After |',
      '|---|---|',
      `| ${name} | ${img(scenario.sideBySide, 'before and after')} |`,
    ].join('\n');
  }
  return [
    `| Scenario | Before (\`${base}\`) | After |`,
    '|---|---|---|',
    `| ${name} | ${img(scenario.before, 'before')} | ${img(scenario.after, 'after')} |`,
  ].join('\n');
}

/** Runs gh in the directory the GIFs' paths are relative to. */
export type Gh = Git;

/** The PR's head moved past the commit the GIFs were recorded for. */
export class HeadMovedError extends Error {}

// The attach (tried in ci#33's trial T1) has gh upload and rewrite local references (lib/blocks.ts,
// lib/attach.ts). The description is read just before each edit. Markdown images take no width, so
// `cellWidth` doesn't apply.

/**
 * Attaches GIFs and writes tables, at most ATTACH_LIMIT files a command; returns gh's description. With `headSha`,
 * stops before editing if the head moved (HeadMovedError).
 *
 * @param options pr; scenarios' GIFs relative to `cwd`; gh must attach (checkGh)
 */
export function attachToPr({
  repo,
  pr,
  cwd,
  scenarios,
  base,
  gh = ghIn(cwd),
  log = console.log,
  headSha,
  readToken,
  change = (body) => scenarios.reduce((b, s) => withBlock(b, s.name, attachmentTable(s, { base })), body),
}: {
  repo: string;
  pr: string;
  cwd: string;
  scenarios: readonly Published[];
  base?: string;
  gh?: Gh;
  log?: (line: string) => void;
  headSha?: string;
  /** reads the description with this token (the Actions token), sparing the attaching person's */
  readToken?: string;
  change?: (body: string) => string;
}) {
  const files = shownFiles(scenarios);
  const readOptions = readToken ? { env: { ...process.env, GH_TOKEN: readToken } } : undefined;
  const view = () =>
    JSON.parse(gh(['pr', 'view', pr, '--repo', repo, '--json', 'body,headRefOid'], readOptions).stdout) as {
      body: string;
      headRefOid: string;
    };
  const read = () => {
    const { body, headRefOid } = view();
    if (headSha && headRefOid !== headSha) {
      throw new HeadMovedError(
        `pr-gif: #${pr}'s head moved on to ${headRefOid.slice(0, 7)} from ${headSha.slice(0, 7)}, which these GIFs are for: that push's own run attaches its GIFs`,
      );
    }
    return body;
  };
  const was = read();
  // After the first edit the rest must follow, or local references stay: no
  // more head checks.
  return attachToDescription({
    repo,
    pr,
    cwd,
    files,
    was,
    body: change(was),
    view: () => view().body,
    gh,
    prefix: 'pr-gif',
    noun: 'GIF',
    log,
  });
}
