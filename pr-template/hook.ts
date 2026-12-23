// A Claude Code `PreToolUse` hook (ci#227): holds a PR's description to the
// shared shape before the agent creates the PR, edits its description or
// pushes its branch, so that CI's `PR description` check is green the first
// time it runs. The apps carry it in `.claude/settings.json` (the sync's
// `sync/claude/settings.json`); it runs `node pr-template/hook.ts` from the
// ci clone the session setup makes, which `~/.claude/rules/jbhirsh-ci.md`
// points into.
//
// It reads the hook's JSON from stdin and, for a Bash command, looks at:
//   - `gh api … repos/O/R/pulls` that creates a PR, and `-X PATCH
//     …/pulls/N` or `…/issues/N` that edits one (an issue's description is
//     left alone: it asks GitHub whether N is a PR): the body is checked with
//     `bodyProblems`, as CI does, naming the checkout's HEAD. Then its writing is held to
//     `prose/rules.ts` (ci#406), an edit only for what it adds or changes; CI doesn't check that;
//   - `git push` of the checked-out branch, plain or with a remote and `HEAD`
//     or the branch's name: the preflight runs. It
//     writes the generated parts of the PR's live description (describe.ts)
//     itself, and holds the push for the commit messages, formatting, Semgrep
//     and the words still missing from the description, all listed at once.
//     A command that changes HEAD and pushes in one go is held: the head
//     that goes out isn't known, so commit first and push on its own.
// With `--after` (a `PostToolUse` hook) it instead checks the commits a `git commit`, `rebase`,
// `cherry-pick`, `am`, `merge`, `pull` or `revert` just wrote against CI's `Commit messages`
// rules, so a subject over 72 characters is reworded when written.
// It then reads the live description after a `gh api` create or edit of it and after a push of
// the branch (`afterDescription`), and holds it to CI's check: a body its `PreToolUse` read
// couldn't see (written by the same command) or a preflight that didn't finish is found within
// seconds, and an edit of the description reruns the check, so the fix needs no new push.
// A failed check blocks with exit code 2 and says how to fix it on stderr.
//
// It allows, saying nothing is wrong, whatever it can't tell, and leaves it
// to CI: a body it can't read (a variable, a `$(…)` other than `$(cat file)`, a
// missing file), a push of any other refspec, a branch with no PR, a PR of
// another branch than the checkout's or whose head the checkout hasn't
// pulled, and any error of its own. It runs `git` and `gh` in the checkout the command works in
// (`enter`: the session's directory, then each `cd` and a pushing `git -C` of the command; a
// session that starts outside a repo is checked there too). Only a Claude session runs it: CI
// stays the check for everything else.

import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { appRoot } from '../lib/app.ts';
import { ghApi } from '../lib/comment.ts';
import { tickedBoxes } from '../visual-review/status.ts';
import { bodyProblems } from './body.ts';
import { proseProblems } from '../prose/check.ts';
import { findPull, repoOf, sh } from './describe.ts';
import { message, preflight, pushCommits, realExists, realRun, realRunAll } from './preflight.ts';
import { problems as commitProblems } from '../commits/check.ts';
import { blockMessage, openThreads } from './threads.ts';
import type { Api } from '../lib/comment.ts';
import type { Deps as PreDeps } from './preflight.ts';
import type { Sh } from './describe.ts';
import { isMain } from '../lib/entry.ts';

export type Deps = {
  sh: Sh;
  api: Api;
  /** a file's text, or null when it can't be read */
  read: (file: string) => string | null;
};

/**
 * The words of a command line, with its quotes taken off. A word that the
 * shell would expand (`$`, a backtick) is marked, since its value is unknown.
 *
 * @param text
 */
export function words(text: string): { text: string; dynamic: boolean }[] {
  const out: { text: string; dynamic: boolean }[] = [];
  let word = '';
  let live = false;
  let dynamic = false;
  let quote: '"' | "'" | null = null;
  const end = () => {
    if (live) out.push({ text: word, dynamic });
    word = '';
    live = false;
    dynamic = false;
  };
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quote === "'") {
      if (c === "'") quote = null;
      else word += c;
    } else if (quote === '"') {
      if (c === '"') quote = null;
      else if (c === '\\' && /["\\$`]/.test(text[i + 1] ?? '')) word += text[++i];
      else {
        if (c === '$' || c === '`') dynamic = true;
        word += c;
      }
    } else if (c === "'" || c === '"') {
      quote = c;
      live = true;
    } else if (c === '\\' && text[i + 1] === '\n') {
      // A line continuation is no character at all.
      i++;
    } else if (c === '\\' && i + 1 < text.length) {
      word += text[++i];
      live = true;
    } else if (/\s/.test(c)) {
      end();
    } else {
      if (c === '$' || c === '`') dynamic = true;
      word += c;
      live = true;
    }
  }
  end();
  return out;
}

/** What a command line holds. */
export type Line = {
  /** its simple commands, without their heredocs */
  commands: string[];
  /** the text of its first heredoc */
  heredoc: string | null;
  /** the text of each file it writes from heredocs (`cat > body.md <<'EOF'`, then any `>>`), by its path */
  files: Map<string, string>;
  /** the rest of what may write a file: its other commands, with their heredocs, and where those in `READS` redirect to */
  others: string;
};

/** Marks a `cat` whose file's text is known. No command holds this character. */
const KNOWN = '\0';

/** Commands that change no file they name, but one they redirect to. */
const READS = /^(?:gh|git add|cat|wc|grep|head|tail|ls|diff|test|echo) /;

/** The files a command redirects its output to. A `>` inside quotes is no redirect. */
const redirects = (command: string) =>
  [...command.matchAll(/(>[ \t]*)?(?:"((?:\\.|[^"\\])*)"|'([^']*)')|>[ \t]*([^\s"'<>&|]+)/g)]
    .map(([, to, double, single, bare]) => bare ?? (to === undefined ? '' : (double ?? single)))
    .join('\n');

/** Splits a command line into what it holds. */
export function split(command: string): Line {
  let heredoc: string | null = null;
  const files = new Map<string, string>();
  const others: string[] = [];
  const rest = command.replace(
    /<<-?[ \t]*(['"]?)([A-Za-z_]\w*)\1([^\n]*)\n([\s\S]*?)\n[ \t]*\2[ \t]*(?=\n|$)/g,
    (_m, _q, _tag, after: string, text: string, at: number) => {
      heredoc ??= text;
      const [before] = /[^\n;&|]*$/.exec(command.slice(0, at)) as RegExpExecArray;
      const [same] = /^[^;&|]*/.exec(after) as RegExpExecArray;
      const whole = `${before} ${same}`;
      const to = /(?<![\d>])(>>?)[ \t]*(['"]?)([^\s'"<>]+)\2/.exec(whole);
      if (to && whole.replace(to[0], '').trim() === 'cat') {
        const file = path.normalize(to[3]);
        // What `>>` adds is known only when the command wrote the start of the file too.
        const start = to[1] === '>>' ? files.get(file) : '';
        if (start !== undefined) {
          files.set(file, `${start}${text}\n`);
          return KNOWN + after;
        }
      }
      others.push(text);
      return after;
    },
  );
  // Outside quotes, `&&`, `||`, `;`, `|` and a newline end a command.
  const commands: string[] = [];
  let quote: string | null = null;
  let current = '';
  for (let i = 0; i < rest.length; i++) {
    const c = rest[i];
    if (quote !== null) {
      if (c === '\\' && quote === '"') {
        current += c + (rest[++i] ?? '');
        continue;
      }
      if (c === quote) quote = null;
      current += c;
      continue;
    }
    if (c === "'" || c === '"') quote = c;
    if (c === '\\') {
      current += c + (rest[++i] ?? '');
      continue;
    }
    if (c === ';' || c === '\n' || c === '|' || (c === '&' && rest[i + 1] === '&')) {
      // The second `&` of `&&`; the second `|` of `||` ends an empty command, which is dropped below.
      if (c === '&') i++;
      commands.push(current);
      current = '';
      continue;
    }
    current += c;
  }
  commands.push(current);
  const all = commands.map((c) => c.trim()).filter((c) => c !== '');
  others.push(...all.filter((c) => !c.includes(KNOWN)).map((c) => (READS.test(c) ? redirects(c) : c)));
  return {
    commands: all.map((c) => c.replace(KNOWN, '')),
    heredoc,
    files,
    others: others.join('\n'),
  };
}

/** Reads a file as it is when the command sends it. Null when another part of the command names it, as it may change it. */
export const readAfter =
  ({ files, others }: Line, read: Deps['read']): Deps['read'] =>
  (file) =>
    others.includes(path.basename(file)) ? null : (files.get(path.normalize(file)) ?? read(file));

/** The hook reads a file before the command runs, so a fix in the same command isn't seen. */
export const FIX_FIRST = 'Fix it in a command of its own first, then send it again.';

/** What a `gh api` call does to a PR. */
export type Call = {
  kind: 'create' | 'edit';
  repo: string;
  /** the PR's number, for an edit */
  number: number | null;
  /** the `head` of a create */
  head: string | null;
  /** the description, or null when it can't be read */
  body: string | null;
};

/** A parsed `gh api` command. */
export type GhApi = {
  verb: string;
  route: string;
  fields: Map<string, { value: string; dynamic: boolean; raw: boolean }>;
  input: { text: string; dynamic: boolean } | null;
};

/**
 * A `gh api` command's method, route (no leading slash or query) and fields.
 *
 * @param command one simple command
 */
export function parseGh(command: string): GhApi | null {
  const w = words(command);
  if (w[0]?.text !== 'gh' || w[1]?.text !== 'api') return null;
  let method: string | null = null;
  let route: string | null = null;
  let input: { text: string; dynamic: boolean } | null = null;
  const fields = new Map<string, { value: string; dynamic: boolean; raw: boolean }>();
  for (let i = 2; i < w.length; i++) {
    const t = w[i].text;
    const value = w[i + 1];
    if (/^(-X|--method)$/.test(t) && value) {
      method = value.text.toUpperCase();
      i++;
    } else if (/^-X./.test(t)) {
      method = t.slice(2).toUpperCase();
    } else if (/^--method=./.test(t)) {
      method = t.slice(9).toUpperCase();
    } else if (/^(-f|--raw-field|-F|--field)$/.test(t) && value) {
      const eq = value.text.indexOf('=');
      if (eq > 0) {
        fields.set(value.text.slice(0, eq), {
          value: value.text.slice(eq + 1),
          dynamic: value.dynamic,
          raw: t === '-f' || t === '--raw-field',
        });
      }
      i++;
    } else if (t === '--input' && value) {
      input = value;
      i++;
    } else if (/^(-H|--header|--jq|-q|--template|-t|--cache|--hostname)$/.test(t)) {
      i++;
    } else if (!t.startsWith('-') && route === null) {
      route = t;
    }
  }
  if (route === null) return null;
  route = route.replace(/^\/+/, '').replace(/\?.*/, '');
  const verb = method ?? (fields.size > 0 || input !== null ? 'POST' : 'GET');
  return { verb, route, fields, input };
}

/**
 * The body a `gh api` command sends, when it can be read: a literal, `@file`, `-f body="$(cat file)"`,
 * or a JSON `--input` file or heredoc. Null when it is built from a variable or can't be read.
 *
 * @param call
 * @param heredoc the text a heredoc gave the command
 * @param read
 */
export function bodyOf(call: GhApi, heredoc: string | null, read: Deps['read']): string | null {
  const { fields, input } = call;
  let body: string | null = null;
  const field = fields.get('body');
  const cat = field && /^\$\(cat\s+([^\s$`;&|()<>]+)\)$/.exec(field.value);
  if (field && cat) {
    // `body="$(cat file)"`, the usual way to send a file through -f.
    body = read(cat[1]);
  } else if (field && !field.dynamic) {
    const file = !field.raw && field.value.startsWith('@') ? field.value.slice(1) : null;
    body = file === null ? field.value : file === '-' ? heredoc : read(file);
  } else if (input !== null && !input.dynamic) {
    const text = input.text === '-' ? heredoc : read(input.text);
    try {
      // `null` parses to null, which has no `body` to read: the throw is the same as for bad JSON.
      const parsed = JSON.parse(text as string) as { body?: unknown };
      if (typeof parsed.body === 'string') body = parsed.body;
    } catch {
      // not JSON, or no text: no body to read
    }
  }
  return body;
}

/**
 * The PR a `gh api` command creates or edits, if it does.
 *
 * @param command one simple command
 * @param heredoc the text a heredoc gave it
 * @param read
 */
export function apiCall(command: string, heredoc: string | null, read: Deps['read']): Call | null {
  const parsed = parseGh(command);
  if (parsed === null) return null;
  const { verb, route, fields } = parsed;
  const m = /^repos\/([^/]+\/[^/]+)\/(pulls|issues)(?:\/(\d+))?$/.exec(route);
  if (!m) return null;
  const [, repo, collection, n] = m;
  const kind =
    verb === 'POST' && collection === 'pulls' && n === undefined
      ? 'create'
      : verb === 'PATCH' && n !== undefined
        ? 'edit'
        : null;
  if (kind === null) return null;
  const number = n === undefined ? null : Number(n);
  const head = fields.get('head');
  const body = bodyOf(parsed, heredoc, read);
  return { kind, repo, number, head: head && !head.dynamic ? head.value : null, body };
}

/** The PR a `gh api …/ccr/ready_for_review` command marks ready, if it does. */
export function readyCall(command: string): { repo: string; number: number } | null {
  const w = words(command);
  if (w[0]?.text !== 'gh' || w[1]?.text !== 'api') return null;
  for (const word of w) {
    const m = /^\/?repos\/([^/]+\/[^/]+)\/pulls\/(\d+)\/ccr\/ready_for_review\/?(?:\?.*)?$/.exec(word.text);
    if (m) return { repo: m[1], number: Number(m[2]) };
  }
  return null;
}

/** Why a PR can't be marked ready (it has unresolved review threads), or null. */
function checkReady(call: { repo: string; number: number }, deps: Deps): string | null {
  if ((repoHere(deps) ?? '').toLowerCase() !== call.repo.toLowerCase()) return null;
  let threads;
  try {
    threads = openThreads(deps.api, call.repo, call.number);
  } catch {
    return null;
  }
  if (threads.length === 0) return null;
  const clone = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  return blockMessage(call.repo, call.number, threads, clone);
}

/**
 * The words without shell redirections (`2>&1`, `>out`, `2> out`, `&>out`, `<in`): they are no
 * argument of the command, and `git push … 2>&1` is the plain push (ci#237: it was read as a
 * third argument and let through unchecked).
 *
 * @param w the words of one simple command
 */
function withoutRedirects(w: string[]): string[] {
  const out: string[] = [];
  for (let i = 0; i < w.length; i++) {
    if (/^(\d*|&)>>?$|^\d*<$/.test(w[i])) i++;
    else if (!/^(\d*|&)(>>?|<)/.test(w[i])) out.push(w[i]);
  }
  return out;
}

/**
 * Where the `-C` of `git [options] <verb>` is in the words, or -1: only the options before the
 * verb count (`git commit -C HEAD` reuses a commit's message; it is no directory).
 */
const dirOption = (w: string[]) => {
  if (w[0] !== 'git') return -1;
  for (let i = 1; i < w.length && w[i].startsWith('-');) {
    if (w[i] === '-C') return i;
    i += ['-c', '--git-dir', '--work-tree', '--namespace', '--exec-path'].includes(w[i]) ? 2 : 1;
  }
  return -1;
};

/** `git -C <dir> …` as `git …`: the directory is `workDir`'s to follow. */
const withoutC = (w: string[]) => {
  const at = dirOption(w);
  return at === -1 ? w : [...w.slice(0, at), ...w.slice(at + 2)];
};

/** The words after `push` of a plain `git push` command (flags kept), else null. */
function pushWords(command: string): string[] | null {
  const w = withoutC(withoutRedirects(words(command).map((x) => x.text)));
  if (w[0] !== 'git') return null;
  const at = w.indexOf('push');
  if (at === -1 || w.slice(1, at).some((x, i, o) => !x.startsWith('-') && o[i - 1] !== '-c')) {
    return null;
  }
  return w.slice(at + 1);
}

/** The branch a `git push` sends, when it is the plain case, else null. */
export function pushOf(command: string): { branch: string | null; remote: string | null } | null {
  const after = pushWords(command);
  if (after === null) return null;
  const takes = new Set(['-o', '--push-option', '--repo', '--receive-pack', '--exec']);
  const positional: string[] = [];
  for (let i = 0; i < after.length; i++) {
    if (takes.has(after[i])) i++;
    else if (/^--(delete|tags|mirror|all|prune|dry-run)$|^-[dn]$/.test(after[i])) {
      return { branch: null, remote: null };
    } else if (!after[i].startsWith('-')) positional.push(after[i]);
  }
  const remote = positional[0] ?? null;
  if (positional.length > 2) return { branch: null, remote };
  const ref = positional[1];
  if (ref === undefined) return { branch: '', remote };
  // `src:dst` (`HEAD:refs/heads/x`, `feature:feature`) sends `src`: what is checked is that head,
  // wherever it lands (the commit-subject check was skipped for these).
  const [src, dst = src] = ref.split(':');
  const plain = /^[\w./-]+$/;
  if (ref.split(':').length > 2 || !plain.test(src) || !plain.test(dst)) return { branch: null, remote };
  return { branch: src === 'HEAD' ? '' : src, remote };
}

/**
 * The directory a command line works in: where the session is (`start`), then each static
 * `cd <dir>` in turn, and the `-C <dir>` of a `git` command that pushes or writes commits. A
 * `cd` with a variable, `-`, or no directory leaves it where it was.
 *
 * @param command a Bash command line
 * @param start the session's directory
 */
export function workDir(command: string, start: string): string {
  let dir = start;
  let target: string | null = null;
  for (const one of split(command).commands) {
    const w = words(one);
    if (w.some((x) => x.dynamic)) continue;
    const t = w.map((x) => x.text);
    if (t[0] === 'cd' && t[1] !== undefined && !t[1].startsWith('-')) {
      dir = path.resolve(dir, t[1].replace(/^~(?=\/|$)/, process.env.HOME ?? '~'));
    }
    const c = dirOption(t);
    if (c !== -1 && t[c + 1] !== undefined && (pushOf(one) !== null || writesCommits(one))) {
      target = path.resolve(dir, t[c + 1]);
    }
  }
  return target ?? dir;
}

/**
 * The top of the git checkout the command works in, or null when that directory isn't in one (or
 * the input isn't a command it can read).
 *
 * @param input the hook's JSON
 */
export function checkoutOf(input: string): string | null {
  try {
    const event = JSON.parse(input) as { cwd?: unknown; tool_input: { command?: unknown } };
    // No input or no command makes `workDir` throw: the same null as for any command it can't read.
    const command = event.tool_input.command as string;
    const start = typeof event.cwd === 'string' ? event.cwd : process.cwd();
    return execFileSync('git', ['-C', workDir(command, start), 'rev-parse', '--show-toplevel'], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
  } catch {
    // not in a checkout: the checks below say nothing, as for any command they can't read
    return null;
  }
}

/**
 * Moves the process into that checkout, so the git, gh and app checks below run there: a session
 * that starts outside a repo (a project's parent folder) still has its pushes checked.
 *
 * @param input the hook's JSON
 */
export function enter(input: string): void {
  const top = checkoutOf(input);
  if (top === null) return;
  process.chdir(top);
  process.env.APP_ROOT = top;
}

/** Whether a command is a git one that moves HEAD (a function, so each mutant of its pattern is tested). */
const movesHead = (command: string) =>
  /\bgit\s+(?:-[Cc]\s+\S+\s+|-(?![Cc]\s)\S*\s+)*(commit|rebase|merge|reset|cherry-pick|am|pull|checkout|switch|revert)\b/.test(
    command,
  );

/**
 * Why a command is not to run, or null.
 *
 * @param command a Bash command line
 * @param deps
 */
export function verdict(command: string, deps: Deps): string | null {
  const line = split(command);
  const { commands, heredoc } = line;
  const read = readAfter(line, deps.read);
  for (const one of commands) {
    const ready = readyCall(one);
    if (ready !== null) {
      const found = checkReady(ready, deps);
      if (found) return found;
      continue;
    }
    const call = apiCall(one, heredoc, read);
    if (call?.body != null) {
      const found = checkCall({ ...call, body: call.body }, deps);
      if (found) return found;
      continue;
    }
  }
  return null;
}

/**
 * Whether the PR's head on GitHub is HEAD or behind it. When the branch is behind GitHub (a bot
 * or "Update branch" moved the PR) a description can't be held to this checkout's HEAD: it has
 * to be pulled first.
 *
 * @param deps
 * @param sha the PR's head
 */
function reaches(deps: Deps, sha: string): boolean {
  try {
    deps.sh('git', ['merge-base', '--is-ancestor', sha, 'HEAD']);
    return true;
  } catch {
    return false;
  }
}

const head = (deps: Deps) => deps.sh('git', ['rev-parse', 'HEAD']).trim();
const branchOf = (deps: Deps) => deps.sh('git', ['rev-parse', '--abbrev-ref', 'HEAD']).trim();
const repoHere = (deps: Deps) => repoOf(deps.sh('git', ['config', '--get', 'remote.origin.url']));

/**
 * The block message when a create or an edit would tick one of the description's owner boxes (Screens approved, New exceptions approved, No GIF needed),
 * or null. That tick is the owner's alone (visual-review/status.ts): a body that keeps a tick
 * the live description already has, as a regenerated one does, passes. An edit of an issue is
 * left alone: the live read says no PR.
 *
 * @param call
 * @param deps
 */
function tickProblem(call: Call & { body: string }, deps: Deps): string | null {
  const sent = tickedBoxes(call.body);
  if (sent === 0) return null;
  if (call.kind === 'edit') {
    try {
      const live = deps.api('GET', `repos/${call.repo}/pulls/${call.number}`) as {
        body?: string | null;
      };
      if (sent <= tickedBoxes(live.body)) return null;
    } catch {
      return null;
    }
  }
  return [
    `PR description: the description you are sending has an owner's box ticked ("Screens approved", "New exceptions approved" or "No GIF needed"). That tick is the owner's, never yours: it says they looked, and \`Visual changes\` passes on it.`,
    'Send the box open (`- [ ]`) and tell the owner the diff page is ready for them to tick it.',
  ].join('\n');
}

/**
 * What is wrong with the body of a create or an edit, or null.
 *
 * @param call
 * @param deps
 */
function checkCall(call: Call & { body: string }, deps: Deps): string | null {
  const ticked = tickProblem(call, deps);
  if (ticked !== null) return ticked;
  const branch = branchOf(deps);
  if (repoHere(deps) !== call.repo) return null;
  let pushed = false;
  let before = '';
  if (call.kind === 'create') {
    if (call.head !== null && call.head !== branch) return null;
  } else {
    // An issue's description is not a PR's: ask which this is.
    let pr: { body?: string | null; head: { ref: string; sha: string } };
    try {
      pr = deps.api('GET', `repos/${call.repo}/pulls/${call.number}`) as typeof pr;
    } catch {
      return null;
    }
    if (pr.head.ref !== branch || !reaches(deps, pr.head.sha)) return null;
    pushed = pr.head.sha !== head(deps);
    before = pr.body ?? '';
  }
  const shape = problems(call.body, head(deps), pushed, `the description you are sending`);
  if (shape !== null) return shape;
  const writing = proseProblems(call.body, before);
  if (writing.length === 0) return null;
  return [
    'PR description: some of its text is hard to read, so it is held:',
    ...writing.map((p) => `  - ${p}`),
    `${FIX_FIRST} CI does not check this.`,
  ].join('\n');
}

/**
 * The block message for a description, or null when it passes.
 *
 * @param body
 * @param at the HEAD the current Revisions row must name
 * @param pushed whether the next push moves the PR's head
 * @param what words for the message
 */
function problems(body: string, at: string | undefined, pushed: boolean, what: string) {
  const found = bodyProblems(body, at, { pushed });
  if (found.length === 0) return null;
  const clone = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  return [
    `PR description: ${what} isn't in the shared shape yet, so CI's check would fail it:`,
    ...found.map((p) => `  - ${p}`),
    `Write the generated parts with \`node ${clone}/pr-template/describe.ts <body file>\` (after the commit, before the push), then fill in the words it lists, and run this again.`,
  ].join('\n');
}

/**
 * Whether a `git push` sends to a `claude/local-run-*` branch: the owner's live-review branches
 * (claude-rules/LOCAL-REVIEW.md), which have no PR and no CI, so there is no description or CI
 * to preflight and the push must be quick. Anything else, any other destination in the same
 * command included, is checked in full.
 *
 * @param command
 */
export function toLocalRun(command: string): boolean {
  const after = pushWords(command);
  if (after === null) return false;
  const positional = after.filter((x) => !x.startsWith('-'));
  const dst = positional[1]?.split(':').pop();
  return positional.length === 2 && /^(refs\/heads\/)?claude\/local-run-[\w.-]+$/.test(dst ?? '');
}

/**
 * Whether the command pushes the checked-out branch, and whether it changes
 * HEAD first (so the head that goes out isn't known yet).
 *
 * @param command
 * @param deps
 */
export function pushing(command: string, deps: Deps): { moves: boolean } | null {
  const { commands } = split(command);
  const here = branchOf(deps);
  const pushes = commands.some((one) => {
    const push = pushOf(one);
    return (
      push !== null &&
      !toLocalRun(one) &&
      (push.remote === null || push.remote === 'origin') &&
      (push.branch === '' || push.branch === here)
    );
  });
  if (!pushes || here === 'HEAD') return null;
  return { moves: commands.some((one) => movesHead(one)) };
}

const realPre: PreDeps = {
  sh,
  api: ghApi,
  run: realRun,
  runAll: realRunAll,
  exists: realExists,
  get root() {
    return appRoot();
  },
};

const real: Deps = {
  sh,
  api: ghApi,
  read: (file) => {
    try {
      return readFileSync(file, 'utf8');
    } catch {
      return null;
    }
  },
};

/**
 * The hook's exit code and message for the JSON Claude Code sends on stdin.
 * A push of the checked-out branch runs the preflight (preflight.ts) after the
 * description checks: it writes the description's generated parts, and holds
 * the push for the commit messages, formatting, Semgrep and the words left.
 *
 * @param input
 * @param deps
 * @param pre the preflight's own dependencies
 */
export async function run(
  input: string,
  deps: Deps = real,
  pre: PreDeps = realPre,
): Promise<{ code: number; message: string }> {
  try {
    const event = JSON.parse(input) as { tool_name?: string; tool_input?: { command?: unknown } };
    const command = event.tool_input?.command;
    if (event.tool_name !== 'Bash' || typeof command !== 'string') return { code: 0, message: '' };
    const found = verdict(command, deps);
    if (found !== null) return { code: 2, message: found };
    const push = pushing(command, deps);
    if (push === null) return { code: 0, message: '' };
    if (push.moves) {
      return {
        code: 2,
        message:
          'Preflight: this command changes HEAD and pushes in one go, so the head that goes out is not known to check. Commit (or rebase) first, then push in its own command.',
      };
    }
    const result = await preflight(pre);
    const why = message(result);
    // What it couldn't check is told on a pass too, so a skipped check is seen.
    if (why === null) return { code: 0, message: result.notes.join('\n') };
    return { code: 2, message: why };
  } catch (error) {
    // A failure of its own never blocks: CI is the check.
    return {
      code: 0,
      message: `PR description hook skipped: ${error instanceof Error ? error.message : String(error)}`,
    };
  }
}

/** Whether a command is a git one that writes commits (a function, so each mutant of its pattern is tested). */
const writesCommits = (command: string) =>
  /\bgit\s+(?:-[Cc]\s+\S+\s+|-(?![Cc]\s)\S*\s+)*(commit|rebase|cherry-pick|am|merge|pull|revert)\b/.test(command);

/**
 * The `PostToolUse` half: right after a command that writes commits, holds them to CI's
 * `Commit messages` rules (commits/check.ts), so a 73-character subject is fixed (amend) when it
 * is written, not found at the push. Looks at the commits ahead of origin's default branch as
 * fetched; says nothing when it can't tell. Exit 2 shows the message to the session.
 *
 * @param input
 * @param deps
 */
export function afterCommit(input: string, deps: Deps = real): { code: number; message: string } {
  try {
    const event = JSON.parse(input) as { tool_name?: string; tool_input: { command?: unknown } };
    if (event.tool_name !== 'Bash') return { code: 0, message: '' };
    // A Bash event with no command makes `split` throw: the same nothing as below.
    if (!split(event.tool_input.command as string).commands.some((one) => writesCommits(one))) {
      return { code: 0, message: '' };
    }
    if (branchOf(deps) === 'HEAD') return { code: 0, message: '' };
    let base: string;
    try {
      base = deps.sh('git', ['symbolic-ref', '--short', 'refs/remotes/origin/HEAD']).trim();
    } catch {
      base = 'origin/main';
    }
    const found = pushCommits(deps.sh, base).flatMap((c) =>
      commitProblems(c).map((p) => `commit ${c.sha} "${c.message.split('\n')[0]}": ${p}`),
    );
    if (found.length === 0) return { code: 0, message: '' };
    return {
      code: 2,
      message: [
        'Commit messages: CI would fail these commits. Amend (or reword, for an earlier one) now, before any push:',
        ...found.map((p) => `  - ${p}`),
      ].join('\n'),
    };
  } catch {
    return { code: 0, message: '' };
  }
}

/**
 * The `PostToolUse` half for the description: right after a command that creates or edits a PR's
 * description, or pushes the branch, reads the description GitHub now holds and holds it to the
 * check CI runs on every push and edit. This catches what the `PreToolUse` read could not: a
 * body written by the same command, a file it couldn't read, a preflight that ran out of time or
 * couldn't reach GitHub. A description edit reruns the check, so the fix needs no new push. Says
 * nothing when it can't tell (no PR, a head GitHub hasn't caught up to, a bot's PR).
 *
 * @param input the hook's JSON
 * @param deps
 */
export function afterDescription(input: string, deps: Deps = real): { code: number; message: string } {
  const none = { code: 0, message: '' };
  try {
    const event = JSON.parse(input) as { tool_name?: string; tool_input: { command?: unknown } };
    if (event.tool_name !== 'Bash') return none;
    const { commands, heredoc } = split(event.tool_input.command as string);
    const branch = branchOf(deps);
    if (branch === 'HEAD') return none;
    const edits = commands.some((one) => {
      const call = apiCall(one, heredoc, () => null);
      return call !== null && (call.head === null || call.head === branch);
    });
    const pushes = commands.some((one) => {
      const push = pushOf(one);
      return (
        push !== null &&
        (push.remote === null || push.remote === 'origin') &&
        (push.branch === '' || push.branch === branch)
      );
    });
    const repo = repoHere(deps);
    if ((!edits && !pushes) || repo === null) return none;
    const pull = findPull(deps.api, repo, branch);
    if (pull === null || pull.author === 'dependabot[bot]' || branch.startsWith('bot/')) return none;
    const live = deps.api('GET', `repos/${repo}/pulls/${pull.number}`) as {
      body: string | null;
      head: { sha: string };
    };
    if (live.head.sha !== head(deps)) return none;
    const found = bodyProblems(live.body, live.head.sha, { pushed: pushes });
    if (found.length === 0) return none;
    const clone = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
    return {
      code: 2,
      message: [
        `PR description: the description on GitHub right now isn't in the shared shape, so CI's \`Description Check\` fails it:`,
        ...found.map((p) => `  - ${p}`),
        `Edit the description now (the check reruns on the edit, no new push needed); \`node ${clone}/pr-template/describe.ts <body file>\` writes the generated parts.`,
      ].join('\n'),
    };
  } catch {
    return none;
  }
}

if (isMain(import.meta.url)) {
  const input = readFileSync(0, 'utf8');
  enter(input);
  const after = process.argv.includes('--after');
  const commits = after ? afterCommit(input) : null;
  const { code, message: text } = after
    ? commits !== null && commits.code !== 0
      ? commits
      : afterDescription(input)
    : await run(input);
  if (text !== '') console.error(text);
  process.exitCode = code;
}
