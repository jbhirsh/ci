/**
 * Claude Code hooks holding a thread to the 13-step path (`steps.ts`).
 *
 * `PreToolUse` on Bash refuses, naming the step and fix:
 *   - auto-merge;
 *   - new issues lacking Goal or Problem and checkboxes;
 *   - bad Plan comments, and issue or Plan writing over `prose/rules.ts` limits;
 *   - PRs closing a Goal issue with no Plan comment, unless titled "Fix" or "Chore".
 *
 * `Stop` (`--stop`) blocks ending while an approved feature has no PR.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { FIX_FIRST } from '../pr-template/hook.ts';
import { bodyOf, parseGh, readAfter, split, words } from '../pr-template/command-line.ts';
import { ghApi } from '../lib/comment.ts';
import { isMain } from '../lib/entry.ts';
import { proseProblems } from '../prose/check.ts';
import { flowDir, isApproved } from './flow.ts';
import { issueProblems, planProblems } from './shape.ts';

export type Deps = {
  read: (file: string) => string | null;
  /** an issue's body, or null when it can't be read */
  issue: (repo: string, n: number) => string | null;
  /** an issue's comment bodies, or null when they can't be read */
  comments: (repo: string, n: number) => string[] | null;
  /** the text an edit would replace (issue or comment); null for a PR's or unreadable */
  live: (route: string) => string | null;
};

function refuse(what: string, items: string[]): string {
  return `${what}, so it is held:\n${items.map((i) => `  - ${i}`).join('\n')}\n${FIX_FIRST}`;
}

const PLAN = '# Plan (current)';

const isAutoMerge = (one: string) => {
  const [gh, group, verb, ...rest] = words(one).map((x) => x.text);
  if (gh !== 'gh') return false;
  if (group === 'pr') return verb === 'merge' && rest.includes('--auto');
  return group === 'api' && (one.includes('/ccr/auto_merge') || one.includes('enablePullRequestAutoMerge'));
};

/** Why an edit of an issue or a Plan comment is held, or null. A PR's description is `pr-template/hook.ts`'s. */
function editVerdict(route: string, body: string, deps: Deps): string | null {
  const at = /^repos\/[^/]+\/[^/]+\/issues\/(comments\/)?\d+$/.exec(route);
  if (at === null || (at[1] !== undefined && !body.startsWith(PLAN))) return null;
  const live = deps.live(route);
  if (live === null) return null;
  const found = proseProblems(body, live);
  return found.length ? refuse('This edit adds text that is hard to read', found) : null;
}

// Best effort, like `pr-template/hook.ts`: reads only `gh api` bodies from literals or files,
// allowing what it can't read and its errors. A free-form issue says `<!-- no-template: why -->`.
export function bashVerdict(command: string, deps: Deps): string | null {
  const line = split(command);
  const { commands, heredoc } = line;
  const read = readAfter(line, deps.read);
  for (const one of commands) {
    if (isAutoMerge(one)) {
      return 'Step 13 · Ready: a thread never turns on auto-merge. The owner merges. Leave the PR ready and say so.';
    }
    const call = parseGh(one);
    if (call === null || !/^(?:POST|PATCH)$/.test(call.verb)) continue;
    const body = bodyOf(call, heredoc, read);
    if (body === null) continue;
    const title = call.fields.get('title')?.value ?? '';
    const held =
      call.verb === 'PATCH' ? editVerdict(call.route, body, deps) : postVerdict(call.route, { body, title }, deps);
    if (held !== null) return held;
  }
  return null;
}

/** Why a new issue, Plan comment or PR is held, or null. */
function postVerdict(route: string, { body, title }: { body: string; title: string }, deps: Deps): string | null {
  const [root, owner, name, kind, ...rest] = route.split('/');
  if (root !== 'repos') return null;
  if (kind === 'issues' && rest.length === 0) return issueVerdict(body);
  if (kind === 'issues' && rest.length === 2 && rest[1] === 'comments') return planVerdict(body);
  if (kind === 'pulls' && rest.length === 0) return pullVerdict(`${owner}/${name}`, { body, title }, deps);
  return null;
}

function issueVerdict(body: string): string | null {
  const shape = body.includes('<!-- no-template:') ? [] : issueProblems(body);
  const found = [...shape, ...proseProblems(body)];
  return found.length ? refuse('This new issue is not ready', found) : null;
}

function planVerdict(body: string): string | null {
  if (!body.startsWith(PLAN)) return null;
  const found = [...planProblems(body), ...proseProblems(body)];
  return found.length ? refuse('This Plan comment is not ready', found) : null;
}

/** A PR that closes a Goal issue waits for that issue's Plan comment. */
function pullVerdict(repo: string, { body, title }: { body: string; title: string }, deps: Deps): string | null {
  const closes = /\b(?:Closes|Fixes|Resolves) #(\d+)/i.exec(body);
  if (closes === null || /^(fix|chore)\b/i.test(title)) return null;
  const n = Number(closes[1]);
  const issue = deps.issue(repo, n);
  const comments = deps.comments(repo, n);
  if (issue === null || comments === null) return null;
  if (!issue.split('\n').some((l) => l.trimEnd() === '## Goal')) return null;
  if (comments.some((c) => c.startsWith(PLAN))) return null;
  return refuse(`This PR closes Goal issue #${n}, which has no Plan comment`, [
    'Step 7 · Plan comment: post the approved plan on the issue first, or use "Part of" for a bug fix or chore.',
  ]);
}

export type StopDeps = {
  /** the saved flow: its repo and issue, or null when this thread has none */
  active: () => { repo: string; issue: string } | null;
  approved: (repo: string, issue: string) => boolean;
  /** whether any PR, open or not, mentions the issue; null when it can't be told */
  hasPr: (repo: string, issue: string) => boolean | null;
  /** the thread's last assistant message, or an empty string */
  lastMessage: (transcript: string) => string;
  tries: (session: string) => number;
  setTries: (session: string, n: number) => void;
};

export const MAX_TRIES = 6;
/** The wake-up asked for on tries 2 to 6. */
const WAITS = ['5 minutes', '10 minutes', '30 minutes', '60 minutes', '2 hours'];

// Asks for the next step, then spaced retries, up to 6 times. A thread ending in a question waits on the
// owner. Approval is on trust (`flow.ts approve`).
export function stopVerdict(input: string, deps: StopDeps): string | null {
  const e = JSON.parse(input) as {
    session_id?: string;
    transcript_path?: string;
    stop_hook_active?: boolean;
  };
  if (e.stop_hook_active) return null;
  const flow = deps.active();
  if (flow === null || !deps.approved(flow.repo, flow.issue)) return null;
  if (deps.hasPr(flow.repo, flow.issue) !== false) return null;
  const last = e.transcript_path === undefined ? '' : deps.lastMessage(e.transcript_path);
  if (/\?[)"'*_\s]*$/.test(last)) return null;
  const session = e.session_id ?? 'unknown';
  const n = deps.tries(session);
  if (n >= MAX_TRIES) return null;
  deps.setTries(session, n + 1);
  const ref = `${flow.repo}#${flow.issue}`;
  return n === 0
    ? `The plan for ${ref} is approved and no PR is open: carry on with step 8 · Implement. If you must stop, tell the owner what you are waiting on, and message the coordinator.`
    : `Still no PR for ${ref} (try ${n + 1} of ${MAX_TRIES}). Carry on, or set a wake-up in ${WAITS[n - 1]} with send_later and message the coordinator that you are stuck.`;
}

const gh = (route: string): unknown => ghApi('GET', route);

export const realDeps: Deps = {
  read: (file) => (existsSync(file) ? readFileSync(file, 'utf8') : null),
  issue: (repo, n) => {
    try {
      return (gh(`repos/${repo}/issues/${n}`) as { body: string | null }).body ?? '';
    } catch {
      return null;
    }
  },
  comments: (repo, n) => {
    try {
      return (gh(`repos/${repo}/issues/${n}/comments?per_page=100`) as { body: string }[]).map((c) => c.body);
    } catch {
      return null;
    }
  },
  live: (route) => {
    try {
      const now = gh(route) as { body: string | null; pull_request?: unknown };
      return now.pull_request === undefined ? (now.body ?? '') : null;
    } catch {
      return null;
    }
  },
};

const stateFile = (session: string) => join(flowDir(), `stop-${session}.json`);

/** The text of the last assistant message in a transcript (JSON lines), or an empty string. */
export function lastAssistantText(transcript: string): string {
  const lines = transcript.trim().split('\n').reverse();
  for (const line of lines) {
    const o = JSON.parse(line) as { type?: string; message?: { content?: unknown } };
    if (o.type !== 'assistant') continue;
    const c = o.message?.content;
    if (typeof c === 'string') return c;
    return ((c ?? []) as { type: string; text?: string }[])
      .filter((x) => x.type === 'text')
      .map((x) => x.text)
      .join('\n');
  }
  return '';
}

export const realStop: StopDeps = {
  active: () => {
    const f = join(flowDir(), 'active.json');
    return existsSync(f) ? (JSON.parse(readFileSync(f, 'utf8')) as ReturnType<StopDeps['active']>) : null;
  },
  approved: (repo, issue) => isApproved(repo, issue),
  hasPr: (repo, issue) => {
    try {
      const all = gh(`repos/${repo}/pulls?state=all&sort=updated&per_page=100`) as {
        body: string | null;
      }[];
      const named = (body: string | null) =>
        [...(body ?? '').matchAll(/(?:Closes|Fixes|Resolves|Part of) (?:[\w.-]+\/[\w.-]+)?#(\d+)\b/gi)].map(
          (m) => m[1],
        );
      return all.some((p) => named(p.body).includes(issue));
    } catch {
      return null;
    }
  },
  lastMessage: (file) => lastAssistantText(readFileSync(file, 'utf8')),
  tries: (s) =>
    existsSync(stateFile(s))
      ? Number((JSON.parse(readFileSync(stateFile(s), 'utf8')) as { tries?: unknown }).tries)
      : 0,
  setTries: (s, n) => {
    mkdirSync(flowDir(), { recursive: true });
    writeFileSync(stateFile(s), JSON.stringify({ tries: n }));
  },
};

/**
 * The hook for one event: exit 2 with a message to refuse, 0 otherwise. Any error of its own is 0.
 *
 * @param input the hook's JSON from stdin
 * @param stop whether this is the Stop hook (`--stop`)
 */
export function run(
  input: string,
  stop: boolean,
  deps: Deps = realDeps,
  stopDeps: StopDeps = realStop,
): { code: number; message: string } {
  try {
    let why: string | null = null;
    if (stop) {
      why = stopVerdict(input, stopDeps);
    } else {
      const e = JSON.parse(input) as { tool_name?: string; tool_input: { command: string } };
      if (e.tool_name === 'Bash') why = bashVerdict(e.tool_input.command, deps);
    }
    return why === null ? { code: 0, message: '' } : { code: 2, message: why };
  } catch {
    return { code: 0, message: '' };
  }
}

if (isMain(import.meta.url)) {
  const { code, message } = run(readFileSync(0, 'utf8'), process.argv.includes('--stop'));
  if (message !== '') console.error(message);
  process.exitCode = code;
}
