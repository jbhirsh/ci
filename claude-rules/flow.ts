/**
 * The feature path's checklist and approval record.
 *
 *   node claude-rules/flow.ts checklist <owner/repo> <issue> [--screens] [--bugfix]
 *   node claude-rules/flow.ts approve <owner/repo> <issue> --message <id>
 *
 * `checklist` prints the 13 step names from the rules file (`steps.ts`), each ✓, ✱ or ○, for the
 * thread to post as its checklist. Only facts GitHub shows are read: the issue (step 1) and the
 * Plan comment (step 7); approval (step 6) is what `approve` recorded. The first step not done is
 * ✱. Mockups and Screens review show only with --screens; --bugfix lists steps 9 to 13 only.
 * `approve` records the owner's explicit yes on trust: a hook cannot see it, so the message id
 * is kept for whoever audits it. `checklist` also saves which issue the thread works on (`active.json`), which the Stop hook reads.
 * Files go under `$FLOW_DIR` (default `~/.claude/flow`).
 */
import { mkdirSync, readFileSync, writeFileSync, existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { ghApi } from '../lib/comment.ts';
import { isMain } from '../lib/entry.ts';
import { parseSteps, type Step } from './steps.ts';

export interface Facts {
  issueExists: boolean;
  planComment: boolean;
  approved: boolean;
}

const SCREENS_ONLY = new Set(['Mockups', 'Screens review']);

export function checklist(
  steps: Step[],
  facts: Facts,
  opts: { screens: boolean; bugfix: boolean },
) {
  const shown = steps.filter(
    (s) => (opts.screens || !SCREENS_ONLY.has(s.name)) && (!opts.bugfix || s.n >= 9),
  );
  const done = (s: Step) =>
    (s.name === 'Ticket' && facts.issueExists) ||
    (s.name === 'Approval' && facts.approved) ||
    (s.name === 'Plan comment' && facts.planComment);
  let current = false;
  return shown
    .map((s) => {
      const mark = done(s) ? '✓' : current ? '○' : ((current = true), '✱');
      return `${mark} ${s.n} ${s.name}`;
    })
    .join('\n');
}

export function flowDir(env = process.env): string {
  return env.FLOW_DIR ?? join(homedir(), '.claude', 'flow');
}

function approvalFile(repo: string, issue: string, dir = flowDir()): string {
  return join(dir, `${repo.replace('/', '-')}-${issue}.json`);
}

export function approve(repo: string, issue: string, message: string, dir = flowDir()): string {
  mkdirSync(dir, { recursive: true });
  const file = approvalFile(repo, issue, dir);
  writeFileSync(file, JSON.stringify({ message, at: new Date().toISOString() }) + '\n');
  return file;
}

export function isApproved(repo: string, issue: string, dir = flowDir()): boolean {
  const file = approvalFile(repo, issue, dir);
  return existsSync(file) && Boolean(JSON.parse(readFileSync(file, 'utf8')).message);
}

export type Io = {
  /** GitHub's answer to a read-only `gh api` route */
  gh: (route: string) => unknown;
  /** the rules file's text */
  rules: () => string;
  dir: string;
};

const USAGE =
  'usage: flow.ts checklist <owner/repo> <issue> [--screens] [--bugfix] | approve <owner/repo> <issue> --message <id>';

/**
 * Runs one command line (the words after `flow.ts`), returning what to print and the exit code.
 *
 * @param argv
 * @param io
 */
export function command(argv: string[], io: Io): { code: number; out: string } {
  const [cmd, repo, issue, ...rest] = argv;
  if (cmd === 'approve' && repo && issue) {
    const at = rest.indexOf('--message');
    const message = at >= 0 ? rest[at + 1] : undefined;
    if (!message) return { code: 2, out: USAGE };
    return { code: 0, out: `recorded: ${approve(repo, issue, message, io.dir)}` };
  }
  if (cmd === 'checklist' && repo && issue) {
    mkdirSync(io.dir, { recursive: true });
    writeFileSync(join(io.dir, 'active.json'), JSON.stringify({ repo, issue }) + '\n');
    const comments = io.gh(`repos/${repo}/issues/${issue}/comments?per_page=100`) as {
      body: string;
    }[];
    const facts = {
      issueExists: true,
      planComment: comments.some((c) => c.body.startsWith('# Plan (current)')),
      approved: isApproved(repo, issue, io.dir),
    };
    const opts = { screens: rest.includes('--screens'), bugfix: rest.includes('--bugfix') };
    return { code: 0, out: checklist(parseSteps(io.rules()), facts, opts) };
  }
  return { code: 2, out: USAGE };
}

export const realIo = (): Io => ({
  gh: (route) => ghApi('GET', route),
  rules: () => readFileSync(new URL('./CLAUDE.md', import.meta.url), 'utf8'),
  dir: flowDir(),
});

if (isMain(import.meta.url)) {
  const { code, out } = command(process.argv.slice(2), realIo());
  console.log(out);
  process.exitCode = code;
}
